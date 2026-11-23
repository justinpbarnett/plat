(() => {
    "use strict";

    const {model, config, name} = window.PLAT;
    const layout = window.PlatLayout;
    const symbols = window.PlatSymbols;
    const board = document.getElementById("board");
    const zoom = document.getElementById("zoom");
    const stats = document.getElementById("stats");
    const svgNamespace = "http://www.w3.org/2000/svg";

    function svg(tag, attributes = {}, parent) {
        const element = document.createElementNS(svgNamespace, tag);
        for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
        if (parent) parent.append(element);
        return element;
    }

    function text(parent, value, x, y, className, options = {}) {
        const element = svg("text", {x, y, class: className, ...options}, parent);
        element.textContent = value;
        return element;
    }

    document.title = name + " · PLAT Architecture";
    const repo = document.getElementById("repo");
    repo.textContent = name;
    repo.title = name;
    const credits = document.getElementById("credits");
    const projects = new Map(Object.values(symbols.SOURCES).map(source => [source.project, source]));
    credits.append("UML symbols · ");
    for (const source of projects.values()) {
        if (credits.childNodes.length > 1) credits.append(" / ");
        const link = document.createElement("a");
        link.href = source.url;
        link.textContent = source.project;
        link.title = source.license;
        credits.append(link);
    }

    function overlaps(a, b) {
        return a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top;
    }

    function spatialIndex(entries) {
        if (!entries.length) return () => [];
        function build(items) {
            const bounds = {left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity};
            for (const {rect} of items) {
                bounds.left = Math.min(bounds.left, rect.left);
                bounds.top = Math.min(bounds.top, rect.top);
                bounds.right = Math.max(bounds.right, rect.right);
                bounds.bottom = Math.max(bounds.bottom, rect.bottom);
            }
            if (items.length <= 12) return {bounds, items};
            const horizontal = bounds.right - bounds.left > bounds.bottom - bounds.top;
            const center = ({rect}) => horizontal ? rect.left + rect.right : rect.top + rect.bottom;
            items.sort((a, b) => center(a) - center(b));
            const middle = Math.floor(items.length / 2);
            return {bounds, children: [build(items.slice(0, middle)), build(items.slice(middle))]};
        }

        const tree = build(entries);
        return area => {
            const matches = [];
            function query(node) {
                if (!overlaps(area, node.bounds)) return;
                if (node.children) node.children.forEach(query);
                else for (const entry of node.items) {
                    if (overlaps(area, entry.rect)) matches.push(entry);
                }
            }
            query(tree);
            return matches;
        };
    }

    function rectangle(x, y, width, height) {
        return {left: x, top: y, right: x + width, bottom: y + height};
    }

    function segment(first, second) {
        return {
            left: Math.min(first.x, second.x), right: Math.max(first.x, second.x),
            top: Math.min(first.y, second.y), bottom: Math.max(first.y, second.y)
        };
    }

    function edgeLabel(edge, atEnd) {
        const path = atEnd ? edge.points.slice().reverse() : edge.points;
        const start = path[0];
        const corner = path[1];
        if (start.y === corner.y) {
            const sign = Math.sign(corner.x - start.x);
            return {x: start.x + sign * 22, y: start.y - 6, anchor: sign < 0 ? "end" : "start"};
        }
        const next = path[2];
        if (!atEnd && next && Math.abs(next.x - corner.x) > 12) {
            const sign = Math.sign(next.x - corner.x);
            return {x: corner.x + sign * 8, y: corner.y - 5, anchor: sign < 0 ? "end" : "start"};
        }
        const sign = Math.sign(corner.y - start.y);
        return {x: start.x + 8, y: start.y + (sign < 0 ? -18 : 25), anchor: "start"};
    }

    function edgeLabels(edge, measure, fontScale, strokeWidth) {
        const labels = [];
        for (const [label, atEnd] of [[edge.label, false], [edge.multiplicity, true]]) {
            if (!label) continue;
            const {x, y, anchor} = edgeLabel(edge, atEnd);
            const {width, actualBoundingBoxLeft, actualBoundingBoxRight,
                actualBoundingBoxAscent, actualBoundingBoxDescent} = measure(label, "meta");
            const origin = anchor === "end" ? x - width * fontScale : x;
            const stroke = strokeWidth / 2;
            const rect = {
                left: origin - actualBoundingBoxLeft * fontScale - stroke,
                right: origin + actualBoundingBoxRight * fontScale + stroke,
                top: y - actualBoundingBoxAscent * fontScale - stroke,
                bottom: y + actualBoundingBoxDescent * fontScale + stroke
            };
            labels.push({label, x, y, anchor, rect});
        }
        return labels;
    }

    function indexedEdges(edges, labelsFor = () => []) {
        const entries = [];
        for (const [index, edge] of edges.entries()) {
            for (let step = 1; step < edge.points.length; step++) {
                entries.push({index, step, rect: segment(edge.points[step - 1], edge.points[step])});
            }
            for (const {rect} of labelsFor(edge)) entries.push({index, rect});
        }
        return spatialIndex(entries);
    }

    function group(parent, box) {
        return svg("g", {"data-element": box.id, "data-kind": box.kind,
            transform: "translate(" + box.x + " " + box.y + ")"}, parent);
    }

    function titleOf(parent, value) {
        svg("title", {}, parent).textContent = value;
    }

    function installMarkers(defs, suffix, scale) {
        for (const [name, marker] of Object.entries(symbols.markers)) {
            const {path, reference, viewBox, width, height, style} = marker;
            const node = svg("marker", {
                id: name + suffix, markerUnits: "userSpaceOnUse", orient: "auto",
                markerWidth: width * scale, markerHeight: height * scale,
                refX: reference[0], refY: reference[1], viewBox, overflow: "visible"
            }, defs);
            svg("path", {d: path, class: style}, node);
        }
    }

    function edgeShape(parent, edge, points, labels, overview, labelScale, labelStroke) {
        const group = svg("g", {"data-from": edge.from, "data-to": edge.to, "data-kind": edge.kind}, parent);
        const path = svg("path", {
            d: "M " + points.map(point => point.x + " " + point.y).join(" L "),
            class: "edge " + edge.kind + (overview && !edge.explicit ? " inferred" : "")
        }, group);
        const marker = symbols.ends[edge.kind];
        path.setAttribute("marker-" + marker.side, "url(#" + marker.name + (overview ? "-overview" : "") + ")");
        const style = overview ? "font-size:" + 10 * labelScale + "px;stroke-width:" + labelStroke + "px" : "";
        for (const {label, x, y, anchor} of labels) {
            text(group, label, x, y, "edge-label", {"text-anchor": anchor, style});
        }
    }

    function collapsedHeading(box, view, parentHeading, measure) {
        const {scale, stretch} = view;
        const inset = 1 / scale;
        const width = box.width * stretch - 2 * inset;
        const left = box.x * stretch + inset;
        const name = box.name.toUpperCase();
        const nameWidthAt = size => value => measure(value, "meta") * size / 10 * 1.1;
        let top = box.y;
        for (let ancestor = parentHeading; ancestor; ancestor = ancestor.parentHeading) {
            if (left < ancestor.right && left + width > ancestor.left) {
                top = Math.max(top, ancestor.bottom + inset);
            }
        }
        const availableHeight = box.y + box.height - top;
        const minimumSize = 8 / scale;
        const sizeToFitWidth = width * 10 / (measure(name, "meta") * 1.1);
        const titleSize = Math.min(12 / scale, availableHeight - inset, Math.max(minimumSize, sizeToFitWidth));
        const displayName = titleSize < minimumSize ? "" :
            sizeToFitWidth >= minimumSize ? name : layout.shorten(name, width, nameWidthAt(titleSize));
        const nameWidth = displayName ? nameWidthAt(titleSize)(displayName) : 0;
        const nameY = top - box.y + (displayName ? availableHeight / 2 : 0);
        return {name: displayName, titleSize, nameY, nameWidth, inset, left, right: left + nameWidth, parentHeading,
            bottom: box.y + nameY + (displayName ? titleSize / 2 : 0), fits: Boolean(displayName),
            summary: box.classCount + (box.classCount === 1 ? " class" : " classes")};
    }

    function packageHeading(box, view, parentHeading, measure) {
        const {scale, stretch, overview} = view;
        const width = box.width * stretch;
        const height = box.height;
        const component = box.kind === "component";
        const titleSize = overview ? Math.max(13, 12 / scale) : 13;
        const metaSize = overview ? Math.max(10, 10 / scale) : 10;
        const inset = overview ? Math.max(8, 3 / scale) : 10;
        const metaWidth = value => measure(value, "meta") * metaSize / 10;
        const summary = box.classCount + (box.classCount === 1 ? " class" : " classes");
        const iconScale = Math.max(1, 0.8 / scale);
        const iconSpace = component ? 20 * iconScale : 0;
        const usable = width - 2 * inset - iconSpace;
        const name = box.name.toUpperCase();
        const titleWidth = value => measure(value, "meta") * titleSize / 10 * 1.1;
        const widthWithSummary = titleWidth(name) + metaWidth(summary) + inset;
        const compactCount = overview && widthWithSummary > usable &&
            (height < 2 * inset + titleSize + metaSize + 2 / scale || metaWidth(summary) > usable);
        const count = compactCount ? String(box.classCount) : summary;
        const countWidth = metaWidth(count);
        const inline = overview && titleWidth(name) + countWidth + inset <= usable;
        const showCount = overview && countWidth <= usable;
        const displayName = layout.shorten(name, usable - (inline ? countWidth + inset : 0), titleWidth);
        const nameWidth = titleWidth(displayName);
        const contentWidth = inline ? nameWidth + countWidth + inset : Math.max(nameWidth, showCount ? countWidth : 0);
        const x = box.x * stretch + inset;
        let top = box.y + inset;
        if (component) top += metaSize + 3;
        for (let ancestor = parentHeading; ancestor; ancestor = ancestor.parentHeading) {
            if (x < ancestor.right && x + contentWidth > ancestor.left) {
                top = Math.max(top, ancestor.bottom + 3 / scale);
            }
        }
        const nameY = top - box.y + titleSize / 2;
        const countY = inline ? nameY : nameY + (titleSize + metaSize) / 2 + inset / 2;
        const bottom = box.y + (showCount ? countY + metaSize / 2 : nameY + titleSize / 2);
        const fits = displayName && showCount && (bottom - box.y - height) * scale + 1 <= 0.001;
        const role = overview && box.role && bottom + metaSize + inset <= box.y + height ?
            layout.shorten(box.role, usable, metaWidth) : "";
        return {titleSize, metaSize, name: displayName, nameWidth, nameY, count, countY, showCount, role, inset,
            summary, iconScale, parentHeading,
            countX: inline ? inset + nameWidth + inset : inset, fits,
            left: x, right: x + (role ? Math.max(contentWidth, metaWidth(role)) : contentWidth),
            bottom: bottom + (role ? metaSize + inset : 0), roleY: bottom - box.y + metaSize / 2 + inset};
    }

    function packageShape(frames, titles, box, state, view, heading) {
        const {width, height} = box;
        const collapsed = state === "collapsed";
        const component = box.kind === "component";
        const tabHeight = layout.tabHeight;
        const frame = group(frames, box);
        if (collapsed || component) {
            svg("rect", {width, height, class: collapsed ? "collapsed-body" : "component-body"}, frame);
        } else {
            const tabWidth = Math.min(width, Math.max(box.tabWidth, (heading.nameWidth + 2 * heading.inset) / view.stretch));
            svg("rect", {y: tabHeight, width, height: height - tabHeight, class: "package-body"}, frame);
            svg("path", {d: symbols.packageTab(tabWidth, tabHeight), class: "package-tab"}, frame);
        }
        const titleGroup = group(titles, {...box, x: box.x * view.stretch});
        titleGroup.classList.add("package-heading");
        titleOf(titleGroup, [box.name, heading.summary, box.role].filter(Boolean).join("\n"));
        const central = {"dominant-baseline": "central"};
        const meta = {style: "font-size:" + heading.metaSize + "px", ...central};
        if (component && !collapsed) {
            const {iconScale, inset} = heading;
            const icon = svg("svg", {x: width * view.stretch - inset - 16 * iconScale,
                y: inset, width: 16 * iconScale, height: 20 * iconScale,
                viewBox: symbols.component.viewBox}, titleGroup);
            svg("path", {d: symbols.component.background, class: "component-glyph-background"}, icon);
            svg("path", {d: symbols.component.foreground, class: "component-glyph-foreground"}, icon);
            text(titleGroup, "«component»", heading.inset, heading.inset + heading.metaSize / 2,
                "component-stereotype", meta);
        }
        const nameClass = "package-title" + (collapsed ? " collapsed-title" : view.overview ? " overview-title" : "");
        if (!collapsed || heading.fits) {
            text(titleGroup, heading.name, heading.inset, heading.nameY, nameClass,
                {style: "font-size:" + heading.titleSize + "px", ...central});
        }
        if (heading.showCount) text(titleGroup, heading.count, heading.countX, heading.countY, "package-count",
            {...meta, "aria-label": heading.summary});
        if (heading.role) text(titleGroup, heading.role, heading.inset, heading.roleY, "package-role", meta);
    }

    function classifierShape(parent, box, close, scale, measure) {
        const {width, height, headerHeight, stereotype} = box;
        const card = group(parent, box);
        titleOf(card, box.name);
        svg("rect", {width, height, class: "class-box"}, card);
        svg("rect", {x: 1, y: 1, width: width - 2, height: headerHeight - 1, class: "class-band"}, card);
        const nameClass = "class-name" + (box.abstract ? " abstract" : "");
        const size = close ? 13 : Math.max(13, 8.5 / scale);
        const name = close ? box.title : layout.shorten(box.name, width - 18,
            value => measure(value, box.abstract ? "abstractName" : "name") * size / 13);
        text(card, name, width / 2, stereotype ? 36 : 30, nameClass,
            {"text-anchor": "middle", style: "font-size:" + size + "px"});
        if (stereotype) text(card, stereotype, width / 2, 17, "stereotype", {"text-anchor": "middle"});

        const divider = y => svg("line", {x1: 0, x2: width, y1: y, y2: y, class: "divider"}, card);
        let y = headerHeight;
        if (!close) {
            divider(y);
            const chipSize = Math.max(9, 7 / scale);
            const chips = [box.counts[0] + " F", box.counts[1] + " M"];
            const chipWidth = Math.max(...chips.map(chip => measure(chip, "meta") * chipSize / 10)) + 14;
            for (const [index, chip] of chips.entries()) {
                const x = width / 2 + (index ? 4 : -chipWidth - 4);
                svg("rect", {x, y: y + 7, width: chipWidth, height: chipSize + 10, class: "chip-box"}, card);
                text(card, chip, x + chipWidth / 2, y + 13 + chipSize * 0.8, "chip",
                    {"text-anchor": "middle", style: "font-size:" + chipSize + "px"});
            }
            return;
        }

        for (const [index, lines] of box.compartments.entries()) {
            divider(y);
            for (const [row, line] of lines.entries()) {
                const className = "member" + (line.static ? " static" : "") +
                    (line.abstract ? " abstract" : "") + (line.more ? " more" : "");
                text(card, line.text, 12, y + 17 + row * layout.memberStep, className);
            }
            y += box.compartmentHeights[index];
        }
    }

    function emptyBoard(message) {
        const empty = document.createElement("p");
        empty.className = "board-message";
        empty.textContent = message;
        board.replaceWith(empty);
        stats.textContent = "0 elements · 0 shapes · 0 ms";
        zoom.value = "100%";
    }

    function start() {
        if (config.views?.architecture === false) {
            document.getElementById("architecture").hidden = true;
            emptyBoard("Architecture is disabled.");
            return;
        }
        const context = document.createElement("canvas").getContext("2d");
        const theme = getComputedStyle(document.body);
        const mono = theme.getPropertyValue("--mem-font");
        const sans = theme.getPropertyValue("--name-font");
        const fonts = {
            name: "600 13px " + sans, abstractName: "italic 600 13px " + sans,
            member: "11px " + mono, abstractMember: "italic 11px " + mono, meta: "10px " + mono
        };
        const widthCache = new Map();
        const metrics = (value, style) => {
            const key = style + "\n" + value;
            if (!widthCache.has(key)) {
                context.font = fonts[style];
                widthCache.set(key, context.measureText(value));
            }
            return widthCache.get(key);
        };
        const measure = (value, style) => metrics(value, style).width;
        const diagram = layout(model, measure, config);
        if (!diagram.boxes.length) {
            emptyBoard("No elements to draw.");
            return;
        }

        const boxes = new Map(diagram.boxes.map(box => [box.id, box]));
        const containers = box => box.kind === "package" || box.kind === "component";
        const hasPackages = diagram.boxes.some(containers);
        const boxIndex = spatialIndex(diagram.boxes.map((box, index) => ({
            box, index, rect: rectangle(box.x, box.y, box.width, box.height)
        })));
        const detailIndex = indexedEdges(diagram.edges, edge => edgeLabels(edge, metrics, 1, 3));
        const overviewIndex = indexedEdges(diagram.packageEdges);
        const overviewLabels = diagram.packageEdges.flatMap((edge, index) =>
            edge.label || edge.multiplicity ? [index] : []);
        const defs = svg("defs", {}, board);
        installMarkers(defs, "", 1);
        const overviewDefs = svg("defs", {}, board);
        const world = svg("g", {id: "world"}, board);
        const camera = {x: 0, y: 0, scale: 1};
        let fitScale = 1;
        let fitStretch = 1;
        let isFitted = true;
        let frame = 0;
        let overviewScale = 0;
        let rendered;
        let viewport = {width: board.clientWidth, height: board.clientHeight};

        function viewAt(scale) {
            const overviewLimit = Math.max(0.43, fitScale * 1.12);
            const overview = hasPackages && scale < overviewLimit;
            const progress = Math.log(Math.max(scale, fitScale) / fitScale) / Math.log(overviewLimit / fitScale);
            const stretch = fitStretch ** Math.max(0, 1 - progress);
            const view = {scale, stretch, overview, horizontal: scale * stretch};
            const visibility = new Map();
            const headings = new Map();
            function state(box) {
                if (visibility.has(box.id)) return visibility.get(box.id);
                const parent = boxes.get(box.parent);
                let value = "visible";
                if (parent && state(parent) !== "visible") value = "hidden";
                else if (containers(box)) {
                    const ancestor = overview ? headings.get(parent?.id) : null;
                    let heading = packageHeading(box, view, ancestor, measure);
                    const width = box.width * view.horizontal;
                    const height = box.height * scale;
                    const small = width < 58 || height < 28;
                    if (overview ? !heading.fits : small) {
                        heading = collapsedHeading(box, view, ancestor, measure);
                        value = heading.fits || (width >= 12 && height >= 8) || !parent ? "collapsed" : "hidden";
                    } else if (small) value = "collapsed";
                    if (value !== "hidden") headings.set(box.id, heading);
                } else if (overview) value = "hidden";
                visibility.set(box.id, value);
                return value;
            }
            return {...view, state, headings};
        }

        function draw() {
            frame = 0;
            const started = performance.now();
            const {scale, x, y} = camera;
            const {width, height} = viewport;
            const view = viewAt(scale);
            rendered = {...view, x, y};
            const {overview, stretch, horizontal, state, headings} = view;
            const area = rectangle(-x / horizontal, -y / scale, width / horizontal, height / scale);
            const projectedArea = rectangle(-x / scale, -y / scale, width / scale, height / scale);
            const labelScale = overview ? 1.1 / scale : 1;
            const labelStroke = overview ? 3 / scale : 3;
            const close = scale >= Math.max(0.96, fitScale * 1.65);

            function visibleEndpoint(id, summarize) {
                for (let box = boxes.get(id); box; box = boxes.get(box.parent)) {
                    const visibility = state(box);
                    if (visibility === "hidden") continue;
                    if (summarize && box.parent && visibility === "collapsed" && !headings.get(box.id).showCount) continue;
                    return box.id;
                }
                return null;
            }

            const markerScale = Math.max(1, 0.7 / scale);
            if (overview && markerScale !== overviewScale) {
                overviewScale = markerScale;
                overviewDefs.replaceChildren();
                installMarkers(overviewDefs, "-overview", markerScale);
            }
            board.dataset.detail = overview ? "far" : close ? "close" : "middle";
            world.setAttribute("transform", "translate(" + x + " " + y + ") scale(" + scale + ")");
            const layers = [svg("g"), svg("g"), svg("g"), svg("g")];
            layers[0].setAttribute("transform", "scale(" + stretch + " 1)");
            let drawn = 0;
            const edges = overview ? diagram.packageEdges : diagram.edges;
            const index = overview ? overviewIndex : detailIndex;
            const markerMargin = 18 * (overview ? markerScale : 1);
            const expanded = rectangle(area.left - markerMargin, area.top - markerMargin,
                width / horizontal + 2 * markerMargin, height / scale + 2 * markerMargin);
            const candidates = new Map();
            for (const entry of index(expanded)) {
                if (!candidates.has(entry.index)) candidates.set(entry.index, []);
                candidates.get(entry.index).push(entry);
            }
            if (overview) {
                for (const index of overviewLabels) {
                    if (!candidates.has(index)) candidates.set(index, []);
                }
            }
            const drawnPairs = new Set();
            for (const [edgeIndex, entries] of [...candidates].sort((a, b) =>
                Number(Boolean(edges[b[0]].explicit)) - Number(Boolean(edges[a[0]].explicit)) || a[0] - b[0])) {
                const edge = edges[edgeIndex];
                const summarize = overview && !edge.explicit;
                let from = visibleEndpoint(edge.from, summarize);
                let to = visibleEndpoint(edge.to, summarize);
                if (from === null || to === null) continue;
                if (overview && edge.explicit && from === to) {
                    from = edge.from;
                    to = edge.to;
                }
                let first = 0;
                let last = edge.points.length - 1;
                if (from !== edge.from || to !== edge.to) {
                    if (!overview || from === to) continue;
                    if (from !== edge.from) first = edge.portals[0].find(portal => portal.id === from)?.index ?? last;
                    if (to !== edge.to) last = edge.portals[1].find(portal => portal.id === to)?.index ?? first;
                }
                if (first >= last) continue;
                const key = overview ? JSON.stringify([from, to]) : null;
                if (overview && !edge.explicit && drawnPairs.has(key)) continue;
                const pathVisible = entries.some(entry => {
                    if (entry.step === undefined || entry.step <= first || entry.step > last) return false;
                    if (overlaps(area, entry.rect)) return true;
                    const markerAtStart = symbols.ends[edge.kind].side === "start";
                    if (entry.step !== (markerAtStart ? first + 1 : last)) return false;
                    const tip = edge.points[markerAtStart ? first : last];
                    const markerBounds = rectangle(tip.x - markerMargin, tip.y - markerMargin,
                        markerMargin * 2, markerMargin * 2);
                    return overlaps(area, markerBounds);
                });
                if (!pathVisible && !edge.label && !edge.multiplicity) continue;
                const points = edge.points.slice(first, last + 1).map(({x, y}) => ({x: x * stretch, y}));
                const labels = edgeLabels({...edge, points}, metrics, labelScale, labelStroke)
                    .filter(({rect}) => overlaps(projectedArea, rect));
                if (!pathVisible && !labels.length) continue;
                if (overview) drawnPairs.add(key);
                edgeShape(layers[1], {...edge, from, to}, points, labels, overview, labelScale, labelStroke);
                drawn++;
            }

            for (const {box} of boxIndex(area).sort((a, b) => a.index - b.index)) {
                const status = state(box);
                if (status === "hidden") continue;
                if (containers(box)) packageShape(layers[0], layers[3], box, status, view, headings.get(box.id));
                else classifierShape(layers[2], box, close, scale, measure);
                drawn++;
            }
            world.replaceChildren(...layers);
            const percentage = scale * 100;
            zoom.value = (percentage >= 10 ? percentage.toFixed(0) : Number(percentage.toPrecision(2))) + "%";
            stats.textContent = diagram.boxes.length + " elements · " + drawn + " shapes · " +
                (performance.now() - started).toFixed(1) + " ms";
        }

        function scheduleDraw() {
            if (!frame) frame = requestAnimationFrame(draw);
        }

        function fit() {
            const {width, height} = viewport;
            const bounds = diagram.bounds;
            const margin = 2 * Math.min(28, width / 12, height / 12);
            fitScale = Math.min(1, (width - margin) / bounds.width, (height - margin) / bounds.height);
            camera.scale = Math.max(fitScale, 0.000001);
            fitStretch = fitScale < 0.12 ? Math.min(5, 0.35 / camera.scale,
                (width - margin) / bounds.width / camera.scale) : 1;
            const horizontal = camera.scale * fitStretch;
            camera.x = (width - bounds.width * horizontal) / 2 - bounds.x * horizontal;
            camera.y = (height - bounds.height * camera.scale) / 2 - bounds.y * camera.scale;
            isFitted = true;
            scheduleDraw();
        }

        function pan(dx, dy) {
            camera.x += dx;
            camera.y += dy;
            isFitted = false;
            scheduleDraw();
        }

        function zoomAt(before, after, factor, title) {
            const next = Math.min(5, Math.max(Math.min(0.025, fitScale / 2), camera.scale * factor));
            const previous = viewAt(camera.scale);
            const view = viewAt(next);
            let x = (before.x - camera.x) / previous.horizontal * view.horizontal;
            let y = (before.y - camera.y) / previous.scale * next;
            const box = title && boxes.get(title.parentNode.dataset.element);
            const oldHeading = box && rendered?.headings.get(box.id);
            const heading = oldHeading && view.state(box) !== "hidden" && view.headings.get(box.id);
            if (oldHeading?.nameWidth && heading?.nameWidth) {
                const offset = (before.x - rendered.x) / rendered.scale - oldHeading.left;
                const fraction = Math.max(0, Math.min(1, offset / oldHeading.nameWidth));
                x = (heading.left + fraction * heading.nameWidth) * next;
                const oldCenter = rendered.y + (box.y + oldHeading.nameY) * rendered.scale;
                const offsetY = (before.y - oldCenter) / (oldHeading.titleSize * rendered.scale);
                y = (box.y + heading.nameY + offsetY * heading.titleSize) * next;
            }
            camera.x = after.x - x;
            camera.y = after.y - y;
            camera.scale = next;
            isFitted = false;
            scheduleDraw();
        }

        function location(event) {
            const rect = board.getBoundingClientRect();
            return {x: event.clientX - rect.left, y: event.clientY - rect.top};
        }

        board.addEventListener("wheel", event => {
            event.preventDefault();
            const cursor = location(event);
            const multiplier = [1, 16, viewport.height][event.deltaMode] ?? 1;
            const delta = (event.deltaY || event.deltaX) * multiplier;
            const exponent = Math.max(-0.55, Math.min(0.55, -delta * (event.ctrlKey ? 0.008 : 0.0025)));
            const title = event.target.closest?.(".package-title");
            zoomAt(cursor, cursor, Math.exp(exponent), title);
        }, {passive: false});

        const pointers = new Map();
        const midpoint = (a, b) => ({x: (a.x + b.x) / 2, y: (a.y + b.y) / 2});
        const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

        board.addEventListener("pointerdown", event => {
            if (event.button !== 0 || pointers.size >= 2) return;
            pointers.set(event.pointerId, location(event));
            board.setPointerCapture(event.pointerId);
        });

        board.addEventListener("pointermove", event => {
            const previous = pointers.get(event.pointerId);
            if (!previous) return;
            const next = location(event);
            pointers.set(event.pointerId, next);
            if (pointers.size === 1) {
                pan(next.x - previous.x, next.y - previous.y);
            } else {
                const peer = [...pointers].find(([id]) => id !== event.pointerId)[1];
                zoomAt(midpoint(previous, peer), midpoint(next, peer),
                    Math.max(1, distance(next, peer)) / Math.max(1, distance(previous, peer)));
            }
        });

        for (const event of ["pointerup", "pointercancel", "lostpointercapture"]) {
            board.addEventListener(event, pointer => pointers.delete(pointer.pointerId));
        }

        const arrows = {ArrowUp: [0, 72], ArrowDown: [0, -72], ArrowLeft: [72, 0], ArrowRight: [-72, 0]};
        window.addEventListener("keydown", event => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            if (Object.hasOwn(arrows, event.key)) pan(...arrows[event.key]);
            else if (event.key.toLowerCase() === "f") fit();
            else return;
            event.preventDefault();
        });

        new ResizeObserver(() => {
            const next = {width: board.clientWidth, height: board.clientHeight};
            if (!next.width || !next.height) return;
            const previous = viewport;
            viewport = next;
            if (isFitted) fit();
            else pan((next.width - previous.width) / 2, (next.height - previous.height) / 2);
        }).observe(board);
        fit();
    }

    Promise.allSettled([document.fonts.load('11px "JetBrains Mono"'), document.fonts.load('700 12px "JetBrains Mono"')])
        .then(start);
})();
