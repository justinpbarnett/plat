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

    function clamp(value, low, high) {
        return Math.max(low, Math.min(high, value));
    }

    function freeFrame(frame, bounds, obstacles, gap) {
        const width = frame.right - frame.left;
        const height = frame.bottom - frame.top;
        const maxX = bounds.right - width;
        const maxY = bounds.bottom - height;
        if (maxX < bounds.left || maxY < bounds.top) return null;
        const preferredX = clamp(frame.left, bounds.left, maxX);
        const preferredY = clamp(frame.top, bounds.top, maxY);
        const rows = new Set([preferredY]);
        for (const obstacle of obstacles) {
            for (const y of [obstacle.top - height - gap, obstacle.bottom + gap]) {
                if (y >= bounds.top && y <= maxY) rows.add(y);
            }
        }
        let best;
        let distance = Infinity;
        for (const y of [...rows].sort((a, b) => Math.abs(a - frame.top) - Math.abs(b - frame.top))) {
            const dy = (y - frame.top) ** 2;
            if (dy >= distance) break;
            const blocked = obstacles.filter(rect => y + height > rect.top - gap && y < rect.bottom + gap)
                .map(rect => [rect.left - width - gap, rect.right + gap]);
            const contains = ([start, end]) => preferredX > start && preferredX < end;
            let candidates = [preferredX];
            if (blocked.some(contains)) {
                const merged = [];
                for (const span of blocked.sort((a, b) => a[0] - b[0])) {
                    const last = merged.at(-1);
                    if (last && span[0] < last[1]) last[1] = Math.max(last[1], span[1]);
                    else merged.push(span);
                }
                candidates = merged.find(contains);
            }
            for (const x of candidates) {
                const displacement = dy + (x - frame.left) ** 2;
                if (x < bounds.left || x > maxX || displacement >= distance) continue;
                best = rectangle(x, y, width, height);
                distance = displacement;
            }
        }
        return best;
    }

    function reconnect(from, to, scale, fraction) {
        const clearance = 12 / scale;
        const horizontalSides = ["left", "right"];
        const verticalSides = ["top", "bottom"];
        function port(rect, side, ratio) {
            const vertical = horizontalSides.includes(side);
            const low = vertical ? (side === "right" ? rect.bodyTop ?? rect.top : rect.top) : rect.left;
            const high = vertical ? rect.bottom : side === "top" ? rect.tabEnd ?? rect.right : rect.right;
            return low + (high - low) * ratio;
        }
        function via(sourceSide, targetSide, track, firstRatio, lastRatio) {
            const point = horizontalSides.includes(sourceSide) ?
                (along, across) => ({x: along, y: across}) : (along, across) => ({x: across, y: along});
            const first = port(from, sourceSide, firstRatio);
            const last = port(to, targetSide, lastRatio);
            return [point(from[sourceSide], first), point(track, first), point(track, last), point(to[targetSide], last)];
        }
        const xGap = Math.max(to.left - from.right, from.left - to.right);
        const yGap = Math.max(to.top - from.bottom, from.top - to.bottom);
        const [start, end] = xGap >= yGap ? horizontalSides : verticalSides;
        const offset = 0.25 + fraction / 2;
        if (Math.max(xGap, yGap) >= 2 * clearance) {
            const forward = to[start] - from[end] >= from[start] - to[end];
            const a = forward ? end : start;
            const b = forward ? start : end;
            const track = Math.min(from[a], to[b]) + Math.abs(from[a] - to[b]) * (0.3 + fraction * 0.4);
            return via(a, b, track, offset, offset);
        }

        const inside = (inner, outer) => inner.left >= outer.left && inner.right <= outer.right &&
            inner.top >= outer.top && inner.bottom <= outer.bottom;
        if (inside(from, to) || inside(to, from)) {
            const side = [...horizontalSides, ...verticalSides].sort((a, b) =>
                Math.abs(from[b] - to[b]) - Math.abs(from[a] - to[a]))[0];
            if (from[side] !== to[side]) return via(side, side, (from[side] + to[side]) / 2, offset, offset);
        }
        const side = xGap >= yGap ? "bottom" : "right";
        const track = Math.max(from[side], to[side]) + clearance * (1 + fraction);
        const lastOffset = port(from, side, offset) === port(to, side, offset) ? offset / 2 : offset;
        return via(side, side, track, offset, lastOffset);
    }

    function edgeWidths(paths, scale, strokeWidth) {
        const axes = [[], []];
        const widths = paths.map(() => strokeWidth);
        for (const [index, {points}] of paths.entries()) {
            for (let step = 1; step < points.length; step++) {
                const rect = segment(points[step - 1], points[step]);
                if (rect.left === rect.right && rect.top !== rect.bottom) axes[0].push({rect, index});
                if (rect.top === rect.bottom && rect.left !== rect.right) axes[1].push({rect, index});
            }
        }
        const reach = strokeWidth / scale;
        for (const [vertical, tracks] of [[true, axes[0]], [false, axes[1]]]) {
            const along = vertical ? ["top", "bottom"] : ["left", "right"];
            const across = vertical ? ["left", "right"] : ["top", "bottom"];
            const nearby = spatialIndex(tracks);
            for (const {rect, index} of tracks) {
                const area = {...rect, [across[0]]: rect[across[0]] - reach, [across[1]]: rect[across[1]] + reach};
                for (const {rect: peer, index: other} of nearby(area)) {
                    if (other <= index || Math.max(rect[along[0]], peer[along[0]]) >=
                        Math.min(rect[along[1]], peer[along[1]])) continue;
                    const clearance = Math.abs(rect[across[0]] - peer[across[0]]) * scale;
                    widths[index] = Math.min(widths[index], clearance);
                    widths[other] = Math.min(widths[other], clearance);
                }
            }
        }
        return widths;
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

    function edgeLabels(edge, measure, fontScale, strokeWidth, overview) {
        const labels = [];
        for (const [label, atEnd] of [[edge.label, false], [edge.multiplicity, true]]) {
            if (!label) continue;
            let {x, y, anchor} = edgeLabel(edge, atEnd);
            if (overview && !atEnd) {
                let longest = 0;
                for (let step = 1; step < edge.points.length; step++) {
                    const [first, last] = [edge.points[step - 1], edge.points[step]];
                    const length = Math.abs(first.x - last.x) + Math.abs(first.y - last.y);
                    if (length <= longest) continue;
                    longest = length;
                    x = (first.x + last.x) / 2 + (first.x === last.x ? 5 * fontScale : 0);
                    y = (first.y + last.y) / 2 - (first.y === last.y ? 5 * fontScale : 0);
                    anchor = first.y === last.y ? "middle" : "start";
                }
            }
            const {width, actualBoundingBoxLeft, actualBoundingBoxRight,
                actualBoundingBoxAscent, actualBoundingBoxDescent} = measure(label, "meta");
            const origin = x - width * fontScale * (anchor === "end" ? 1 : anchor === "middle" ? 0.5 : 0);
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

    function indexedEdges(paths, markerMargin) {
        const entries = [];
        for (const [index, {edge, points, labels}] of paths.entries()) {
            for (let step = 1; step < points.length; step++) {
                entries.push({index, rect: segment(points[step - 1], points[step])});
            }
            const tip = symbols.ends[edge.kind].side === "start" ? points[0] : points.at(-1);
            entries.push({index, rect: rectangle(tip.x - markerMargin, tip.y - markerMargin,
                2 * markerMargin, 2 * markerMargin)});
            for (const {rect} of labels) entries.push({index, rect});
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

    function edgeShape(parent, {edge, points, labels}, overview, labelScale, labelStroke, strokeWidth) {
        const group = svg("g", {"data-from": edge.from, "data-to": edge.to, "data-kind": edge.kind}, parent);
        const path = svg("path", {
            d: "M " + points.map(point => point.x + " " + point.y).join(" L "),
            class: "edge " + edge.kind + (overview && !edge.explicit ? " inferred" : ""),
            style: "stroke-width:" + strokeWidth + "px"
        }, group);
        const marker = symbols.ends[edge.kind];
        path.setAttribute("marker-" + marker.side, "url(#" + marker.name + (overview ? "-overview" : "") + ")");
        const style = overview ? "font-size:" + 10 * labelScale + "px;stroke-width:" + labelStroke + "px" : "";
        for (const {label, x, y, anchor} of labels) {
            text(group, label, x, y, "edge-label", {"text-anchor": anchor, style});
        }
    }

    function packageHeading(box, view, parentHeading, measure, collapsed) {
        const {scale, stretch, overview} = view;
        const component = box.kind === "component";
        const fullTitleSize = overview ? Math.max(13, 12 / scale) : 13;
        const metaSize = overview ? Math.max(10, 10 / scale) : 10;
        const inset = overview || collapsed ? Math.max(3, 3 / scale) : 10;
        const name = box.name.toUpperCase();
        const titleSize = collapsed ? Math.max(13, 9.5 / scale) : fullTitleSize;
        const titleWidth = value => measure(value, "packageTitle") * titleSize / 10;
        const width = collapsed ? titleWidth(name) + 2 * inset : box.width * stretch;
        const metaWidth = value => measure(value, "meta") * metaSize / 10;
        const summary = box.classCount + (box.classCount === 1 ? " class" : " classes");
        const iconScale = Math.max(1, 0.8 / scale);
        const iconSpace = component && !collapsed ? 20 * iconScale : 0;
        const usable = width - 2 * inset - iconSpace;
        const widthWithSummary = titleWidth(name) + metaWidth(summary) + inset;
        const compactCount = overview && widthWithSummary > usable &&
            (box.height < 2 * inset + titleSize + metaSize + 2 / scale || metaWidth(summary) > usable);
        const count = compactCount ? String(box.classCount) : summary;
        const countWidth = metaWidth(count);
        const inline = overview && !collapsed && titleWidth(name) + countWidth + inset <= usable;
        const showCount = overview && !collapsed && countWidth <= usable;
        const displayName = overview || collapsed ? name : layout.shorten(name, usable, titleWidth);
        const nameWidth = titleWidth(displayName);
        const role = overview && !collapsed && box.role ? layout.shorten(box.role, usable, metaWidth) : "";
        const contentWidth = Math.max(metaWidth(role), inline ? nameWidth + countWidth + inset :
            Math.max(nameWidth, showCount ? countWidth : 0));
        const x = box.x * stretch + inset;
        let top = box.y + inset;
        if (component && !collapsed) top += metaSize + 3;
        for (let ancestor = collapsed ? null : parentHeading; ancestor; ancestor = ancestor.parentHeading) {
            if (x < ancestor.content.right && x + contentWidth > ancestor.content.left) {
                top = Math.max(top, ancestor.content.bottom + 3 / scale);
            }
        }
        const nameY = top - box.y + titleSize / 2;
        const countY = inline ? nameY : nameY + (titleSize + metaSize) / 2 + inset / 2;
        const bottom = box.y + (showCount ? countY + metaSize / 2 : nameY + titleSize / 2);
        const roleGap = 2 / scale;
        const headingBottom = Math.max(bottom + (role ? metaSize + roleGap : 0),
            component && !collapsed ? box.y + inset + 20 * iconScale : bottom);
        const fits = nameWidth <= usable && showCount && headingBottom + inset <= box.y + box.height &&
            (!component || metaWidth("«component»") <= usable);
        const frame = rectangle(box.x * stretch, box.y, width, collapsed ? titleSize + 2 * inset : box.height);
        if (!collapsed && !component) {
            frame.tabEnd = frame.left + Math.min(width, Math.max(box.tabWidth * stretch, nameWidth + 2 * inset));
            frame.bodyTop = frame.top + layout.tabHeight;
        }
        const content = {left: x, top: component && !collapsed ? box.y + inset : top,
            right: component && !collapsed ? frame.right - inset : x + contentWidth, bottom: headingBottom};
        return {titleSize, metaSize, name: displayName, nameWidth, nameY, count, countY, showCount, role, inset,
            summary, iconScale, parentHeading, frame, content, countX: inline ? inset + nameWidth + inset : inset,
            fits, roleY: bottom - box.y + metaSize / 2 + roleGap};
    }

    function packageShape(frames, titles, box, state, view, heading) {
        const {left: x, top: y, right, bottom} = heading.frame;
        const width = right - x;
        const height = bottom - y;
        const collapsed = state === "collapsed";
        const component = box.kind === "component";
        const tabHeight = layout.tabHeight;
        const projected = {...box, x, y};
        const frame = group(frames, projected);
        if (collapsed || component) {
            svg("rect", {width, height, class: collapsed ? "collapsed-body" : "component-body"}, frame);
        } else {
            const tabWidth = heading.frame.tabEnd - x;
            svg("rect", {y: tabHeight, width, height: height - tabHeight, class: "package-body"}, frame);
            svg("path", {d: symbols.packageTab(tabWidth, tabHeight), class: "package-tab"}, frame);
        }
        const titleGroup = group(titles, projected);
        titleGroup.classList.add("package-heading");
        titleOf(titleGroup, [box.name, heading.summary, box.role].filter(Boolean).join("\n"));
        const central = {"dominant-baseline": "central"};
        const meta = {style: "font-size:" + heading.metaSize + "px", ...central};
        if (component && !collapsed) {
            const {iconScale, inset} = heading;
            const icon = svg("svg", {x: width - inset - 16 * iconScale,
                y: inset, width: 16 * iconScale, height: 20 * iconScale,
                viewBox: symbols.component.viewBox}, titleGroup);
            svg("path", {d: symbols.component.background, class: "component-glyph-background"}, icon);
            svg("path", {d: symbols.component.foreground, class: "component-glyph-foreground"}, icon);
            text(titleGroup, "«component»", heading.inset, heading.inset + heading.metaSize / 2,
                "component-stereotype", meta);
        }
        const nameClass = "package-title" + (collapsed ? " collapsed-title" : view.overview ? " overview-title" : "");
        text(titleGroup, heading.name, heading.inset, heading.nameY, nameClass,
            {style: "font-size:" + heading.titleSize + "px", ...central});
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
        const strokeWidth = Number.parseFloat(theme.getPropertyValue("--edge-w")) || 1;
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
        const measure = (value, style) => style === "packageTitle" ?
            metrics(value, "meta").width + Array.from(value).length * 0.6 : metrics(value, style).width;
        const diagram = layout(model, measure, config);
        if (!diagram.boxes.length) {
            emptyBoard("No elements to draw.");
            return;
        }

        const boxes = new Map(diagram.boxes.map(box => [box.id, box]));
        const containers = box => box.kind === "package" || box.kind === "component";
        const packages = [];
        const classifiers = [];
        for (const [index, box] of diagram.boxes.entries()) {
            if (containers(box)) packages.push({box, index});
            else classifiers.push({box, index, rect: rectangle(box.x, box.y, box.width, box.height)});
        }
        const classifierIndex = spatialIndex(classifiers);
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
        let zoomAnchor;
        let packageView;
        let detailEdges;
        let rendered;
        let viewport = {width: board.clientWidth, height: board.clientHeight};

        function viewAt(scale, anchor) {
            const overviewLimit = Math.max(0.43, fitScale * 1.12);
            const overview = scale < overviewLimit;
            const progress = Math.log(Math.max(scale, fitScale) / fitScale) / Math.log(overviewLimit / fitScale);
            const stretch = fitStretch ** Math.max(0, 1 - progress);
            if (packageView?.scale === scale && packageView.stretch === stretch &&
                packageView.overview === overview && packageView.anchor === anchor) return packageView;
            const view = {scale, stretch, overview, horizontal: scale * stretch, anchor};
            const visibility = new Map();
            const headings = new Map();
            function state(box) {
                if (visibility.has(box.id)) return visibility.get(box.id);
                const parent = boxes.get(box.parent);
                let value = "visible";
                const parentVisible = !parent || state(parent) === "visible";
                const anchored = box.id === anchor;
                if (!parentVisible && !anchored) value = "hidden";
                else if (containers(box)) {
                    const ancestor = overview && parentVisible ? headings.get(parent?.id) : null;
                    let heading = packageHeading(box, view, ancestor, measure, false);
                    const small = box.width * view.horizontal < 58 || box.height * scale < 28;
                    if (!parentVisible || (overview ? !heading.fits : small)) {
                        heading = packageHeading(box, view, ancestor, measure, true);
                        value = "collapsed";
                    }
                    headings.set(box.id, heading);
                } else if (overview) value = "hidden";
                visibility.set(box.id, value);
                return value;
            }
            const active = packages.filter(({box}) => state(box) !== "hidden");
            const expanded = active.filter(({box}) => state(box) === "visible");
            const occupied = expanded.map(({box}) => headings.get(box.id).content);
            const {width, height} = diagram.bounds;
            const gap = 3 / scale;
            const padX = Math.max(gap, (viewport.width / scale - width * stretch) / 2 - 8 / scale);
            const padY = Math.max(gap, (viewport.height / scale - height) / 2 - 8 / scale);
            const bounds = rectangle(-padX, -padY, width * stretch + 2 * padX, height + 2 * padY);
            const unrestricted = {left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity};
            const enclosing = box => {
                const ids = new Set();
                for (let parent = boxes.get(box.parent); parent; parent = boxes.get(parent.parent)) ids.add(parent.id);
                return ids;
            };
            for (const {box} of active) {
                if (state(box) !== "collapsed") continue;
                const heading = headings.get(box.id);
                const ancestors = enclosing(box);
                const otherFrames = expanded.filter(({box}) => !ancestors.has(box.id))
                    .map(({box}) => headings.get(box.id).frame);
                const obstacles = [...occupied, ...otherFrames];
                const preferred = heading.frame;
                const parent = ancestors.has(box.parent) && state(boxes.get(box.parent)) === "visible" ?
                    headings.get(box.parent).frame : null;
                heading.frame = (parent && freeFrame(preferred, parent, obstacles, gap)) ||
                    freeFrame(preferred, bounds, obstacles, gap) || freeFrame(preferred, unrestricted, obstacles, gap);
                occupied.push(heading.frame);
            }
            const packageIndex = spatialIndex(active.map(entry => ({...entry, rect: headings.get(entry.box.id).frame})));
            const allExpanded = expanded.length === packages.length;
            return packageView = {...view, state, headings, packageIndex, allExpanded};
        }

        function planEdges(view, labelScale, labelStroke, markerScale) {
            const {overview, state, headings, stretch, scale} = view;
            const endpoints = new Map();
            function visibleEndpoint(id) {
                if (!endpoints.has(id)) {
                    let box = boxes.get(id);
                    while (box && state(box) === "hidden") box = overview ? boxes.get(box.parent) : null;
                    endpoints.set(id, box);
                }
                return endpoints.get(id);
            }
            const groups = new Map();
            for (const edge of overview ? diagram.packageEdges : diagram.edges) {
                const from = visibleEndpoint(edge.from);
                const to = visibleEndpoint(edge.to);
                if (!from || !to || (from === to && (overview || state(from) === "collapsed"))) continue;
                const key = JSON.stringify([from.id, to.id]);
                if (!groups.has(key)) groups.set(key, []);
                const group = groups.get(key);
                if (!overview || edge.explicit || !group.length) group.push({edge, from, to});
            }
            const frameFor = box => headings.get(box.id)?.frame ??
                rectangle(box.x * stretch, box.y, box.width * stretch, box.height);
            const paths = [];
            for (const group of groups.values()) {
                const kept = overview && group.some(({edge}) => edge.explicit) ?
                    group.filter(({edge}) => edge.explicit) : group;
                for (const [lane, {edge, from, to}] of kept.entries()) {
                    const moved = from.id !== edge.from || to.id !== edge.to ||
                        state(from) === "collapsed" || state(to) === "collapsed";
                    if (!edge.points.length && !moved) continue;
                    const reciprocal = from !== to && groups.has(JSON.stringify([to.id, from.id]));
                    let fraction = (lane + 1) / (kept.length + 1);
                    if (reciprocal) fraction = (fraction + Number(from.id > to.id)) / 2;
                    const route = moved ? reconnect(frameFor(from), frameFor(to), scale, fraction) :
                        edge.points.map(({x, y}) => ({x: x * stretch, y}));
                    const points = route.filter((p, i) => !i || p.x !== route[i - 1].x || p.y !== route[i - 1].y);
                    if (points.length < 2) continue;
                    const resolved = {...edge, from: from.id, to: to.id, points};
                    const labels = edgeLabels(resolved, metrics, labelScale, labelStroke, overview);
                    paths.push({edge: resolved, points, labels});
                }
            }
            return {paths, index: indexedEdges(paths, 18 * markerScale)};
        }

        function draw() {
            frame = 0;
            const started = performance.now();
            const {scale, x, y} = camera;
            const {width, height} = viewport;
            const view = viewAt(scale, zoomAnchor);
            const {overview, state, headings} = view;
            rendered = {headings, scale, x, y};
            const area = rectangle(-x / scale, -y / scale, width / scale, height / scale);
            const labelScale = overview ? 1.1 / scale : 1;
            const labelStroke = overview ? 3 / scale : 3;
            const close = scale >= Math.max(0.96, fitScale * 1.65);

            const markerScale = Math.max(1, 0.7 / scale);
            if (overview && markerScale !== overviewScale) {
                overviewScale = markerScale;
                overviewDefs.replaceChildren();
                installMarkers(overviewDefs, "-overview", markerScale);
            }
            board.dataset.detail = overview ? "far" : close ? "close" : "middle";
            world.setAttribute("transform", "translate(" + x + " " + y + ") scale(" + scale + ")");
            const layers = [svg("g"), svg("g"), svg("g"), svg("g")];
            let drawn = 0;
            view.edges ??= !overview && view.allExpanded ? (detailEdges ??= planEdges(view, 1, 3, 1)) :
                planEdges(view, labelScale, labelStroke, overview ? markerScale : 1);
            const visibleEdges = new Set(view.edges.index(area).map(entry => entry.index));
            const paths = [...visibleEdges].sort((a, b) => a - b).map(index => {
                const path = view.edges.paths[index];
                return {...path, labels: path.labels.filter(({rect}) => overlaps(area, rect))};
            });
            if (overview) paths.sort((a, b) => Number(Boolean(a.edge.explicit)) - Number(Boolean(b.edge.explicit)));
            const widths = overview ? paths.map(() => strokeWidth) : edgeWidths(paths, scale, strokeWidth);
            for (const [index, path] of paths.entries()) {
                edgeShape(layers[1], path, overview, labelScale, labelStroke, widths[index]);
            }
            drawn += paths.length;

            const visibleBoxes = [...view.packageIndex(area), ...(overview ? [] : classifierIndex(area))];
            for (const {box} of visibleBoxes.sort((a, b) => a.index - b.index)) {
                const status = state(box);
                if (status === "hidden") continue;
                const heading = headings.get(box.id);
                if (heading) {
                    packageShape(layers[0], layers[3], box, status, view, heading);
                } else classifierShape(layers[2], box, close, scale, measure);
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
            packageView = undefined;
            fitScale = Math.min(1, (width - margin) / bounds.width, (height - margin) / bounds.height);
            camera.scale = Math.max(fitScale, 0.000001);
            fitStretch = fitScale < 0.12 ? Math.min(5, 0.35 / camera.scale,
                (width - margin) / bounds.width / camera.scale) : 1;
            const horizontal = camera.scale * fitStretch;
            camera.x = (width - bounds.width * horizontal) / 2 - bounds.x * horizontal;
            camera.y = (height - bounds.height * camera.scale) / 2 - bounds.y * camera.scale;
            isFitted = true;
            zoomAnchor = undefined;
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
            if (next === camera.scale && before.x === after.x && before.y === after.y) return;
            const previous = viewAt(camera.scale, zoomAnchor);
            const box = title && boxes.get(title.parentNode.dataset.element);
            const view = viewAt(next, box?.id);
            let x = (before.x - camera.x) / previous.horizontal * view.horizontal;
            let y = (before.y - camera.y) / previous.scale * next;
            const oldHeading = box && rendered?.headings.get(box.id);
            if (oldHeading && view.state(box) !== "hidden") {
                const heading = view.headings.get(box.id);
                const offset = (before.x - rendered.x) / rendered.scale - oldHeading.frame.left - oldHeading.inset;
                const fraction = Math.max(0, Math.min(1, offset / oldHeading.nameWidth));
                x = (heading.frame.left + heading.inset + fraction * heading.nameWidth) * next;
                const oldCenter = rendered.y + (oldHeading.frame.top + oldHeading.nameY) * rendered.scale;
                const offsetY = (before.y - oldCenter) / (oldHeading.titleSize * rendered.scale);
                y = (heading.frame.top + heading.nameY + offsetY * heading.titleSize) * next;
            }
            camera.x = after.x - x;
            camera.y = after.y - y;
            camera.scale = next;
            zoomAnchor = box?.id;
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
            packageView = undefined;
            if (isFitted) fit();
            else pan((next.width - previous.width) / 2, (next.height - previous.height) / 2);
        }).observe(board);
        fit();
    }

    Promise.allSettled([document.fonts.load('11px "JetBrains Mono"'), document.fonts.load('700 12px "JetBrains Mono"')])
        .then(start);
})();
