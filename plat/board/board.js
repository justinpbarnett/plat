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

    function indexedEdges(edges, measure) {
        const entries = [];
        for (const [index, edge] of edges.entries()) {
            for (let step = 1; step < edge.points.length; step++) {
                entries.push({index, step, rect: segment(edge.points[step - 1], edge.points[step])});
            }
            for (const [label, atEnd] of [[edge.label, false], [edge.multiplicity, true]]) {
                if (!label) continue;
                const {x, y, anchor} = edgeLabel(edge, atEnd);
                const width = measure(label, "meta");
                const rect = rectangle(anchor === "end" ? x - width : x, y - 12, width, 15);
                entries.push({index, rect});
            }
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

    function edgeShape(parent, edge, points, overview) {
        const group = svg("g", {"data-from": edge.from, "data-to": edge.to, "data-kind": edge.kind}, parent);
        const path = svg("path", {
            d: "M " + points.map(point => point.x + " " + point.y).join(" L "),
            class: "edge " + edge.kind
        }, group);
        const marker = symbols.ends[edge.kind];
        path.setAttribute("marker-" + marker.side, "url(#" + marker.name + (overview ? "-overview" : "") + ")");
        for (const [label, atEnd] of [[edge.label, false], [edge.multiplicity, true]]) {
            if (!label || overview) continue;
            const {x, y, anchor} = edgeLabel(edge, atEnd);
            text(group, label, x, y, "edge-label", {"text-anchor": anchor});
        }
    }

    function packageShape(frames, titles, box, state, scale, overview, measure) {
        const {width, height} = box;
        const collapsed = state === "collapsed";
        const component = box.kind === "component";
        const tabHeight = layout.tabHeight;
        let titleSize = overview ?
            Math.max(11, Math.min(16 / scale, Math.max(12 / scale, Math.min(width * 0.07, 38)))) :
            Math.max(11, Math.min(20, 9 / scale));
        if (collapsed) titleSize = Math.min(titleSize, width * 0.22, height * 0.5);
        const metaSize = Math.max(10, Math.min(11 / scale, titleSize * 0.85));
        const label = box.name.toUpperCase();
        const titleWidth = value => measure(value, "meta") * titleSize / 10 * 1.11;
        const count = box.classCount + (box.classCount === 1 ? " class" : " classes");
        const countWidth = measure(count, "meta") * metaSize / 10;
        const indent = 10;
        const inlineCount = overview && !collapsed && width > indent + titleWidth(label) + countWidth + 30;
        const nameWidth = width - indent - 10 - (inlineCount ? countWidth + 14 : 0);
        const displayName = layout.shorten(label, nameWidth, titleWidth);
        const titleY = component ? titleSize * 0.9 + 6 : 7;
        const summaryY = inlineCount ? titleY : titleY + titleSize + 3;
        const fullTabWidth = Math.min(width, Math.max(
            box.tabWidth, indent + titleWidth(displayName) + 12 + (inlineCount ? countWidth + 14 : 0)
        ));
        const frame = group(frames, box);
        if (collapsed || component) {
            svg("rect", {width, height, class: collapsed ? "collapsed-body" : "component-body"}, frame);
        } else {
            svg("rect", {y: tabHeight, width, height: height - tabHeight, class: "package-body"}, frame);
            svg("path", {d: symbols.packageTab(fullTabWidth, tabHeight), class: "package-tab"}, frame);
        }
        const heading = group(titles, box);
        heading.classList.add("package-heading");
        titleOf(heading, box.name + (box.role ? "\n" + box.role : ""));
        const hanging = {"dominant-baseline": "hanging"};
        if (component && !collapsed) {
            text(heading, "«component»", indent, 6, "component-stereotype",
                {style: "font-size:" + metaSize + "px", ...hanging});
        }
        const nameClass = "package-title" + (collapsed ? " collapsed-title" : overview ? " overview-title" : "");
        text(heading, displayName, indent, titleY, nameClass,
            {style: "font-size:" + titleSize + "px", ...hanging});
        if (!overview || collapsed) return;
        const countX = inlineCount ? indent + titleWidth(displayName) + 14 : indent;
        const meta = {style: "font-size:" + metaSize + "px", ...hanging};
        text(heading, count, countX, summaryY, "package-count", meta);
        if (box.role) {
            const role = layout.shorten(box.role, width - indent - 10,
                value => measure(value, "meta") * metaSize / 10);
            text(heading, role, indent, Math.max(summaryY + metaSize, titleY + titleSize) + 3, "package-role", meta);
        }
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
        const measure = (value, style) => {
            const key = style + "\n" + value;
            if (!widthCache.has(key)) {
                context.font = fonts[style];
                widthCache.set(key, context.measureText(value).width);
            }
            return widthCache.get(key);
        };
        const diagram = layout(model, measure, config);
        if (!diagram.boxes.length) {
            emptyBoard("No elements to draw.");
            return;
        }

        const boxes = new Map(diagram.boxes.map(box => [box.id, box]));
        const containers = box => box.kind === "package" || box.kind === "component";
        const boxIndex = spatialIndex(diagram.boxes.map((box, index) => ({
            box, index, rect: rectangle(box.x, box.y, box.width, box.height)
        })));
        const detailIndex = indexedEdges(diagram.edges, measure);
        const overviewIndex = indexedEdges(diagram.packageEdges, measure);
        const defs = svg("defs", {}, board);
        installMarkers(defs, "", 1);
        const overviewDefs = svg("defs", {}, board);
        const world = svg("g", {id: "world"}, board);
        const camera = {x: 0, y: 0, scale: 1};
        let fitScale = 1;
        let isFitted = true;
        let frame = 0;
        let overviewScale = 0;
        let viewport = {width: board.clientWidth, height: board.clientHeight};

        function draw() {
            frame = 0;
            const started = performance.now();
            const {scale, x, y} = camera;
            const {width, height} = viewport;
            const area = rectangle(-x / scale, -y / scale, width / scale, height / scale);
            const overview = scale < Math.max(0.43, fitScale * 1.12);
            const close = scale >= Math.max(0.96, fitScale * 1.65);
            const detail = overview ? "far" : close ? "close" : "middle";
            const visibility = new Map();
            function state(box) {
                if (visibility.has(box.id)) return visibility.get(box.id);
                const parent = boxes.get(box.parent);
                let value = "visible";
                if (parent && state(parent) !== "visible") value = "hidden";
                else if (containers(box) && (box.width * scale < 58 || box.height * scale < 28)) value = "collapsed";
                else if (overview && !containers(box)) value = "hidden";
                visibility.set(box.id, value);
                return value;
            }

            function visibleEndpoint(id) {
                for (let box = boxes.get(id); box; box = boxes.get(box.parent)) {
                    if (state(box) !== "hidden") return box.id;
                }
                return null;
            }

            const markerScale = Math.max(1, 0.7 / scale);
            if (overview && markerScale !== overviewScale) {
                overviewScale = markerScale;
                overviewDefs.replaceChildren();
                installMarkers(overviewDefs, "-overview", markerScale);
            }
            board.dataset.detail = detail;
            world.setAttribute("transform", "translate(" + x + " " + y + ") scale(" + scale + ")");
            const layers = [svg("g"), svg("g"), svg("g"), svg("g")];
            let drawn = 0;
            const edges = overview ? diagram.packageEdges : diagram.edges;
            const index = overview ? overviewIndex : detailIndex;
            const markerMargin = 18 * (overview ? markerScale : 1);
            const expanded = rectangle(area.left - markerMargin, area.top - markerMargin,
                width / scale + 2 * markerMargin, height / scale + 2 * markerMargin);
            const candidates = new Map();
            for (const entry of index(expanded)) {
                if (!candidates.has(entry.index)) candidates.set(entry.index, []);
                candidates.get(entry.index).push(entry);
            }
            const drawnPairs = new Set();
            for (const [edgeIndex, entries] of [...candidates].sort((a, b) => a[0] - b[0])) {
                const edge = edges[edgeIndex];
                const from = visibleEndpoint(edge.from);
                const to = visibleEndpoint(edge.to);
                if (from === null || to === null) continue;
                let first = 0;
                let last = edge.points.length - 1;
                if (from !== edge.from || to !== edge.to) {
                    if (!overview || from === to) continue;
                    if (from !== edge.from) first = edge.portals[0].find(portal => portal.id === from)?.index ?? last;
                    if (to !== edge.to) last = edge.portals[1].find(portal => portal.id === to)?.index ?? first;
                }
                if (first >= last) continue;
                const visible = entries.some(entry => {
                    if (entry.step === undefined) return overlaps(area, entry.rect);
                    if (entry.step <= first || entry.step > last) return false;
                    if (overlaps(area, entry.rect)) return true;
                    const markerAtStart = symbols.ends[edge.kind].side === "start";
                    if (entry.step !== (markerAtStart ? first + 1 : last)) return false;
                    const tip = edge.points[markerAtStart ? first : last];
                    const markerBounds = rectangle(tip.x - markerMargin, tip.y - markerMargin,
                        markerMargin * 2, markerMargin * 2);
                    return overlaps(area, markerBounds);
                });
                if (!visible) continue;
                if (overview) {
                    const key = JSON.stringify([from, to]);
                    if (drawnPairs.has(key)) continue;
                    drawnPairs.add(key);
                }
                edgeShape(layers[1], {...edge, from, to}, edge.points.slice(first, last + 1), overview);
                drawn++;
            }

            for (const {box} of boxIndex(area).sort((a, b) => a.index - b.index)) {
                const status = state(box);
                if (status === "hidden") continue;
                if (containers(box)) packageShape(layers[0], layers[3], box, status, scale, overview, measure);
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
            camera.x = (width - bounds.width * camera.scale) / 2 - bounds.x * camera.scale;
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

        function zoomAt(before, after, factor) {
            const next = Math.min(5, Math.max(Math.min(0.025, fitScale / 2), camera.scale * factor));
            const ratio = next / camera.scale;
            camera.x = after.x - (before.x - camera.x) * ratio;
            camera.y = after.y - (before.y - camera.y) * ratio;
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
            zoomAt(cursor, cursor, Math.exp(exponent));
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
