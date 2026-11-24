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

    function outset(rect, margin) {
        return {left: rect.left - margin, right: rect.right + margin,
            top: rect.top - margin, bottom: rect.bottom + margin};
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

    function contains(outer, inner) {
        return inner.left >= outer.left && inner.right <= outer.right &&
            inner.top >= outer.top && inner.bottom <= outer.bottom;
    }

    function crosses(line, rect) {
        return line.left === line.right ?
            line.left > rect.left && line.left < rect.right && line.top < rect.bottom && line.bottom > rect.top :
            line.top > rect.top && line.top < rect.bottom && line.left < rect.right && line.right > rect.left;
    }

    function routeQueue() {
        const items = [];
        return {
            get size() { return items.length; },
            push(item) {
                let at = items.length;
                items.push(item);
                while (at) {
                    const parent = (at - 1) >> 1;
                    if (items[parent].priority <= item.priority) break;
                    items[at] = items[parent];
                    at = parent;
                }
                items[at] = item;
            },
            pop() {
                const first = items[0];
                const tail = items.pop();
                if (!items.length) return first;
                let at = 0;
                while (2 * at + 1 < items.length) {
                    let child = 2 * at + 1;
                    if (items[child + 1]?.priority < items[child].priority) child++;
                    if (tail.priority <= items[child].priority) break;
                    items[at] = items[child];
                    at = child;
                }
                items[at] = tail;
                return first;
            }
        };
    }

    const sides = ["right", "left", "bottom", "top"];
    const steps = [[1, 0], [-1, 0], [0, 1], [0, -1]];

    function* routeAround(start, finish, target, frames, area, scale, phase, occupied, limit) {
        function coordinates(key, lower, upper) {
            const low = area[lower];
            const high = area[upper];
            const boundaries = [...new Set([low, high, ...frames.flatMap(rect =>
                [clamp(rect[lower], low, high), clamp(rect[upper], low, high)])])].sort((a, b) => a - b);
            const rails = [];
            for (let i = 1; i < boundaries.length; i++) {
                const a = boundaries[i - 1];
                const b = boundaries[i];
                const inset = Math.min((b - a) / 2, 2 / scale) * phase;
                rails.push(a + inset);
            }
            return [...new Set([...rails, ...start.map(port => port[key]), ...finish.map(port => port[key])])]
                .sort((a, b) => a - b);
        }

        const xs = coordinates("x", "left", "right");
        const ys = coordinates("y", "top", "bottom");
        const cols = new Map(xs.map((x, index) => [x, index]));
        const rows = new Map(ys.map((y, index) => [y, index]));
        const cell = (col, row) => row * xs.length + col;
        const goals = new Map(finish.map(port => [cell(cols.get(port.x), rows.get(port.y)), port]));
        const queue = routeQueue();
        const costs = new Map();
        const blockers = [new Map(), new Map()];
        const turnCost = 16 / scale;
        const distanceWeight = 4;
        function offer(col, row, direction, cost, previous, port) {
            const id = cell(col, row) * 4 + direction;
            if ((costs.get(id) ?? Infinity) <= cost) return;
            costs.set(id, cost);
            const x = xs[col];
            const y = ys[row];
            const distance = Math.max(0, target.left - x, x - target.right) +
                Math.max(0, target.top - y, y - target.bottom);
            queue.push({id, col, row, direction, cost, priority: cost + distanceWeight * distance, previous, port});
        }
        for (const port of start) offer(cols.get(port.x), rows.get(port.y), port.direction, port.penalty, null, port);
        while (queue.size && limit-- > 0) {
            if (limit % 64 === 0) yield;
            const current = queue.pop();
            if (current.cost !== costs.get(current.id)) continue;
            const {col, row} = current;
            const arrival = goals.get(cell(col, row));
            if (arrival && arrival.direction !== current.direction) {
                const points = [arrival.tip];
                let outgoing = arrival.direction ^ 1;
                for (let node = current; node; node = node.previous) {
                    if (node.direction !== outgoing) points.push({x: xs[node.col], y: ys[node.row]});
                    if (node.port) points.push(node.port.tip);
                    outgoing = node.direction;
                }
                return points.reverse();
            }
            for (let direction = 0; direction < steps.length; direction++) {
                if (direction === (current.direction ^ 1)) continue;
                const [dx, dy] = steps[direction];
                const x = xs[col + dx];
                const y = ys[row + dy];
                if (x === undefined || y === undefined) continue;
                const axis = direction >> 1;
                const cross = axis ? x : y;
                const a = axis ? ys[row] : xs[col];
                const b = axis ? y : x;
                const low = direction & 1 ? b : a;
                const high = direction & 1 ? a : b;
                const lines = blockers[axis];
                let spans = lines.get(cross);
                if (!spans) {
                    spans = [];
                    for (const rect of frames) {
                        if (axis ? rect.left < cross && rect.right > cross : rect.top < cross && rect.bottom > cross) {
                            spans.push(axis ? [rect.top, rect.bottom] : [rect.left, rect.right]);
                        }
                    }
                    const merged = [];
                    for (const span of spans.sort((a, b) => a[0] - b[0])) {
                        const last = merged.at(-1);
                        if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
                        else merged.push(span);
                    }
                    lines.set(cross, spans = merged);
                }
                let lo = 0;
                let hi = spans.length;
                while (lo < hi) {
                    const middle = (lo + hi) >> 1;
                    if (spans[middle][1] <= low) lo = middle + 1;
                    else hi = middle;
                }
                if (spans[lo]?.[0] < high || occupied(axis, cross, low, high)) continue;
                const bend = direction !== current.direction ? turnCost : 0;
                offer(col + dx, row + dy, direction, current.cost + high - low + bend, current);
            }
        }
        return [];
    }

    const routePadding = 24;

    function connectorTracks(scale) {
        const lanes = [new Map(), new Map()];
        const exact = [new Map(), new Map()];
        let routed = 0;
        const bucket = value => Math.floor(value * scale / 8);
        function reserve(axis, cross, a, b) {
            if (a === b) return;
            const key = bucket(cross);
            if (!lanes[axis].has(key)) lanes[axis].set(key, []);
            const lane = {cross, start: Math.min(a, b), end: Math.max(a, b)};
            lanes[axis].get(key).push(lane);
            if (!exact[axis].has(cross)) exact[axis].set(cross, []);
            exact[axis].get(cross).push(lane);
        }
        function occupied(axis, cross, start, end) {
            return exact[axis].get(cross)?.some(lane => start < lane.end && end > lane.start);
        }
        function crowded(axis, cross, start, end) {
            const gap = 1.25 / scale;
            for (let key = bucket(cross - gap); key <= bucket(cross + gap); key++) {
                if (lanes[axis].get(key)?.some(lane => Math.abs(cross - lane.cross) < gap &&
                    start < lane.end && end > lane.start)) return true;
            }
            return false;
        }
        function track(axis, low, high, preferred, start, end, clearance, avoid) {
            const used = new Set(avoid === undefined ? [] : [avoid]);
            const first = bucket(low - clearance);
            const last = bucket(high + clearance);
            const keys = last - first < lanes[axis].size ?
                Array.from({length: last - first + 1}, (_, i) => first + i) : lanes[axis].keys();
            for (const key of keys) {
                if (key < first || key > last) continue;
                for (const lane of lanes[axis].get(key) ?? []) {
                    if (start < lane.end && end > lane.start) used.add(lane.cross);
                }
            }
            const tracks = [-Infinity, ...[...used].sort((a, b) => a - b), Infinity];
            let best = preferred;
            let space = -Infinity;
            for (let i = 1; i < tracks.length; i++) {
                const left = tracks[i - 1];
                const right = tracks[i];
                const lo = Math.max(low, left);
                const hi = Math.min(high, right);
                if (lo > hi) continue;
                const safeLow = Math.max(lo, left + clearance);
                const safeHigh = Math.min(hi, right - clearance);
                const choice = safeLow <= safeHigh ? clamp(preferred, safeLow, safeHigh) :
                    clamp(!Number.isFinite(left) ? lo : !Number.isFinite(right) ? hi : (left + right) / 2, lo, hi);
                const room = Math.min(clearance, choice - left, right - choice);
                if (room < space || (room === space && Math.abs(choice - preferred) >= Math.abs(best - preferred))) continue;
                space = room;
                best = choice;
            }
            return best;
        }
        function add(points) {
            for (let i = 1; i < points.length; i++) {
                const a = points[i - 1];
                const b = points[i];
                if (a.y === b.y) reserve(0, a.y, a.x, b.x);
                else reserve(1, a.x, a.y, b.y);
            }
        }
        function* connect(from, to, labeled, obstacles, required, area) {
            const clearance = (labeled ? 14 : 2) / scale;
            const xGap = Math.max(to.left - from.right, from.left - to.right);
            const yGap = Math.max(to.top - from.bottom, from.top - to.bottom);
            const [start, end] = xGap >= yGap ? ["left", "right"] : ["top", "bottom"];
            let a;
            let b;
            let exterior = false;
            if (Math.max(xGap, yGap) >= 4 / scale) {
                const forward = to[start] - from[end] >= from[start] - to[end];
                [a, b] = forward ? [end, start] : [start, end];
            } else if (contains(from, to) || contains(to, from)) {
                a = b = ["left", "right", "top", "bottom"].sort((l, r) =>
                    Math.abs(from[r] - to[r]) - Math.abs(from[l] - to[l]))[0];
            }
            if (!a || from[a] === to[b]) {
                a = b = xGap >= yGap ? "bottom" : "right";
                exterior = true;
            }
            const horizontal = a === "left" || a === "right";
            const axis = Number(!horizontal);
            const startAt = from[a];
            const endAt = to[b];
            const gap = Math.abs(startAt - endAt);
            const low = exterior ? Math.max(startAt, endAt) + 7 / scale : Math.min(startAt, endAt) + gap * 0.2;
            const high = exterior ? low + 16 / scale : Math.max(startAt, endAt) - gap * 0.2;
            function portRange(rect, side) {
                const sideways = side === "left" || side === "right";
                const min = sideways ? (side === "right" ? rect.bodyTop ?? rect.top : rect.top) : rect.left;
                const max = sideways ? rect.bottom : side === "top" ? rect.tabEnd ?? rect.right : rect.right;
                const inset = Math.min(3 / scale, (max - min) / 4);
                return [min + inset, max - inset];
            }
            function port(rect, side, at, avoid) {
                const [min, max] = portRange(rect, side);
                return track(axis, min, max, (min + max) / 2,
                    Math.min(at, low), Math.max(at, high), clearance, avoid);
            }
            const first = port(from, a, startAt);
            const last = port(to, b, endAt, first);
            const bend = track(1 - axis, low, high, exterior ? low : (low + high) / 2,
                Math.min(first, last), Math.max(first, last), clearance);
            const point = horizontal ? (along, cross) => ({x: along, y: cross}) : (along, cross) => ({x: cross, y: along});
            const dogleg = at => [point(startAt, first), point(at, first), point(at, last), point(endAt, last)].filter(
                (p, i, all) => !i || p.x !== all[i - 1].x || p.y !== all[i - 1].y);
            const direct = dogleg(bend);
            let points = direct;
            function sharesTrack(line, used) {
                return line.top === line.bottom ? used(0, line.top, line.left, line.right) :
                    used(1, line.left, line.top, line.bottom);
            }
            function blocked(first, last, used) {
                const line = segment(first, last);
                return sharesTrack(line, used) || obstacles(line).some(rect => crosses(line, rect));
            }
            const approach = 8 / scale;
            if (obstacles) {
                function clear(path, used) {
                    if (path.length < 2) return false;
                    const last = path.at(-1);
                    const lead = path.at(-2);
                    return Math.abs(last.x - lead.x) + Math.abs(last.y - lead.y) >= approach &&
                        !path.slice(1).some((p, i) => blocked(path[i], p, used));
                }
                if (!clear(direct, crowded)) {
                    points = undefined;
                    for (const fraction of [0.2, 0.8, 0, 1]) {
                        const path = dogleg(low + fraction * (high - low));
                        if (!clear(path, crowded)) continue;
                        points = path;
                        break;
                    }
                    if (!points && required && clear(direct, occupied)) points = direct;
                }
            }
            if (!points) {
                const phase = 0.25 + 0.5 * (++routed * 0.618033988749895 % 1);
                function ports(rect, other, preferredSide, preferredCross, reach, used) {
                    const inward = contains(rect, other);
                    return sides.flatMap((side, direction) => {
                        const axis = direction < 2 ? 0 : 1;
                        const [min, max] = portRange(rect, side);
                        if (min >= max) return [];
                        const at = rect[side];
                        const positions = [phase, 1 - phase].map(fraction => min + fraction * (max - min));
                        if (labeled) {
                            const sign = direction % 2 === Number(inward) ? 1 : -1;
                            const reach = at + sign * 12 / scale;
                            positions.unshift(track(axis, min, max, (min + max) / 2,
                                Math.min(at, reach), Math.max(at, reach), clearance));
                        }
                        if (side === preferredSide) positions.unshift(preferredCross);
                        const outward = direction ^ Number(inward);
                        const [dx, dy] = steps[outward];
                        return [...new Set(positions)].flatMap(cross => {
                            const tip = {x: axis ? cross : at, y: axis ? at : cross};
                            const x = tip.x + dx * reach;
                            const y = tip.y + dy * reach;
                            return blocked(tip, {x, y}, used) ? [] :
                                [{x, y, tip, direction: outward, penalty: side === preferredSide ? 0 : 4 / scale}];
                        });
                    });
                }
                const frames = obstacles(area);
                function* search(used, limit, reach = approach) {
                    const start = ports(from, to, a, first, Math.min(reach, 4 / scale), used);
                    const finish = ports(to, from, b, last, reach, used);
                    if (!start.length || !finish.length) return [];
                    return yield* routeAround(start, finish, to, frames, area, scale, phase, used, limit);
                }
                points = yield* search(crowded, required ? 1200 : 2400);
                if (!points.length) points = yield* search(occupied, labeled ? 12000 : 3000, 4 / scale);
                if (!points.length && labeled) points = yield* search(occupied, 12000, 1 / scale);
                if (!points.length && required) points = direct;
            }
            if (points.slice(1).some((p, i) => sharesTrack(segment(points[i], p), occupied))) return [];
            add(points);
            return points;
        }
        return {connect, add};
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

    function edgeLabels(edge, measure, fontScale, strokeWidth, blocked) {
        const labels = [];
        for (const [label, atEnd] of [[edge.label, false], [edge.multiplicity, true]]) {
            if (!label) continue;
            const {width, actualBoundingBoxLeft, actualBoundingBoxRight,
                actualBoundingBoxAscent, actualBoundingBoxDescent} = measure(label, "meta");
            function place({x, y, anchor}) {
                const origin = x - width * fontScale * (anchor === "end" ? 1 : anchor === "middle" ? 0.5 : 0);
                const stroke = strokeWidth / 2;
                const rect = {
                    left: origin - actualBoundingBoxLeft * fontScale - stroke,
                    right: origin + actualBoundingBoxRight * fontScale + stroke,
                    top: y - actualBoundingBoxAscent * fontScale - stroke,
                    bottom: y + actualBoundingBoxDescent * fontScale + stroke
                };
                return {label, x, y, anchor, rect};
            }
            let candidate = place(edgeLabel(edge, atEnd));
            if (blocked) {
                const segments = edge.points.slice(1).map((last, index) => {
                    const first = edge.points[index];
                    return {first, last, span: Math.abs(first.x - last.x) + Math.abs(first.y - last.y)};
                });
                if (!atEnd) segments.sort((a, b) => b.span - a.span);
                else segments.reverse();
                const above = 5 * fontScale;
                const below = above + actualBoundingBoxAscent * fontScale;
                let fallback;
                search: for (const {first, last} of segments) {
                    for (const fraction of [0.5, 0.25, 0.75]) {
                        const x = first.x + (last.x - first.x) * fraction;
                        const y = first.y + (last.y - first.y) * fraction;
                        const choices = first.y === last.y ? [
                            {x, y: y - above, anchor: "middle"}, {x, y: y + below, anchor: "middle"}
                        ] : [{x: x + above, y, anchor: "start"}, {x: x - above, y, anchor: "end"}];
                        for (const choice of choices) {
                            const placed = place(choice);
                            fallback ??= placed;
                            if (blocked(placed.rect) || labels.some(({rect}) => overlaps(placed.rect, rect))) continue;
                            candidate = placed;
                            break search;
                        }
                    }
                    candidate = fallback ?? candidate;
                }
            }
            labels.push(candidate);
        }
        return labels;
    }

    function edgeBounds({edge, points, labels}, markerMargin) {
        const segments = points.slice(1).map((point, i) => segment(points[i], point));
        const tip = symbols.ends[edge.kind].side === "start" ? points[0] : points.at(-1);
        return [...segments, outset(segment(tip, tip), markerMargin), ...labels.map(({rect}) => rect)];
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
        if (edge.count > 1) titleOf(group, edge.count + " package dependencies");
        const style = overview ? "font-size:" + 10 * labelScale + "px;stroke-width:" + labelStroke + "px" : "";
        for (const {label, x, y, anchor} of labels) {
            text(group, label, x, y, "edge-label", {"text-anchor": anchor, style});
        }
    }

    function packageHeading(box, view, parentHeading, measure, collapsed, shortName, pinnedSpace = 0) {
        const {scale, stretchX, stretchY, overview} = view;
        const y = box.y * stretchY;
        const height = box.height * stretchY;
        const component = box.kind === "component";
        const widthAtScale = box.width * stretchX;
        const name = box.name.toUpperCase();
        const nameAtTen = measure(name, "packageTitle");
        const pinned = pinnedSpace > 0;
        const pinnedSize = pinned ? Math.min(widthAtScale * 8 / Math.max(92, nameAtTen), pinnedSpace / 4, 12 / scale) : 0;
        const fullTitleSize = pinned ? pinnedSize : overview ? Math.max(13, 12 / scale) : 13;
        const metaSize = pinned ? pinnedSize * 0.83 : overview ? Math.max(10, 10 / scale) : 10;
        const inset = pinned ? pinnedSize / 4 : overview || collapsed ? Math.max(3, 3 / scale) : 10;
        const titleSize = collapsed ? Math.max(13, 9.5 / scale) : fullTitleSize;
        const titleWidth = value => measure(value, "packageTitle") * titleSize / 10;
        const compactName = shortName ?? name;
        const width = collapsed ? titleWidth(compactName) + 2 * inset : box.width * stretchX;
        const metaWidth = value => measure(value, "meta") * metaSize / 10;
        const summary = box.classCount + (box.classCount === 1 ? " class" : " classes");
        const iconScale = pinned ? pinnedSize / 13 : Math.max(1, 0.8 / scale);
        const iconSpace = component && !collapsed ? 20 * iconScale : 0;
        const usable = width - 2 * inset - iconSpace;
        const widthWithSummary = titleWidth(name) + metaWidth(summary) + inset;
        const compactCount = overview && widthWithSummary > usable &&
            (height < 2 * inset + titleSize + metaSize + 2 / scale || metaWidth(summary) > usable);
        const count = compactCount ? String(box.classCount) : summary;
        const countWidth = metaWidth(count);
        const inline = overview && !collapsed && titleWidth(name) + countWidth + inset <= usable;
        const showCount = overview && !collapsed && metaSize * scale >= 9 && countWidth <= usable;
        const displayName = collapsed ? compactName : overview ? name : layout.shorten(name, usable, titleWidth);
        const nameWidth = titleWidth(displayName);
        const role = showCount && box.role ? layout.shorten(box.role, usable, metaWidth) : "";
        const contentWidth = Math.max(metaWidth(role), inline ? nameWidth + countWidth + inset :
            Math.max(nameWidth, showCount ? countWidth : 0));
        const x = box.x * stretchX + inset;
        let top = y + inset;
        if (component && !collapsed) top += metaSize + 3;
        for (let ancestor = collapsed || pinned ? null : parentHeading; ancestor; ancestor = ancestor.parentHeading) {
            if (x < ancestor.content.right + 3 / scale && x + contentWidth > ancestor.content.left - 3 / scale) {
                top = Math.max(top, ancestor.content.bottom + 3 / scale);
            }
        }
        const nameY = top - y + titleSize / 2;
        const countY = inline ? nameY : nameY + (titleSize + metaSize) / 2 + inset / 2;
        const bottom = y + (showCount ? countY + metaSize / 2 : nameY + titleSize / 2);
        const roleGap = pinned ? 2 : 2 / scale;
        const headingBottom = Math.max(bottom + (role ? metaSize + roleGap : 0),
            component && !collapsed ? y + inset + 20 * iconScale : bottom);
        const fits = nameWidth <= usable && (!overview || showCount) && headingBottom + inset <= y + height &&
            (!component || metaWidth("«component»") <= usable);
        const frame = rectangle(box.x * stretchX, y, width, collapsed ? titleSize + 2 * inset : height);
        if (!collapsed && !component) {
            frame.tabEnd = frame.left + Math.min(width, Math.max(box.tabWidth * stretchX, nameWidth + 2 * inset));
            frame.bodyTop = frame.top + layout.tabHeight;
        }
        const content = {left: x, top: component && !collapsed ? y + inset : top,
            right: component && !collapsed ? frame.right - inset : x + contentWidth, bottom: headingBottom};
        return {titleSize, metaSize, name: displayName, nameWidth, nameY, count, countY, showCount, role, inset,
            summary, iconScale, parentHeading, frame, content, countX: inline ? inset + nameWidth + inset : inset,
            fits, roleY: bottom - y + metaSize / 2 + roleGap, offsetX: 0, offsetY: 0};
    }

    function packageTitleGroup(parent, box, heading) {
        const title = group(parent, {...box, x: heading.frame.left + heading.offsetX, y: heading.frame.top + heading.offsetY});
        title.classList.add("package-heading");
        titleOf(title, [box.name, heading.summary, box.role].filter(Boolean).join("\n"));
        return title;
    }

    function packageTitle(parent, heading, style, anchor = false) {
        return text(parent, heading.name, heading.inset, heading.nameY, "package-title " + style, {
            "dominant-baseline": "central", style: "font-size:" + heading.titleSize + "px" +
                (anchor ? ";stroke:var(--pkg);stroke-width:3px;paint-order:stroke;vector-effect:non-scaling-stroke" : "")
        });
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
        const titleGroup = packageTitleGroup(titles, box, heading);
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
        packageTitle(titleGroup, heading, collapsed ? "collapsed-title" : view.overview ? "overview-title" : "");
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
        const started = performance.now();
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
        const detailPaths = diagram.edges.filter(edge => edge.points.length >= 2).map(edge => {
            const path = {edge, points: edge.points, labels: edgeLabels(edge, metrics, 1, 3)};
            return {...path, bounds: edgeBounds(path, 18)};
        });
        const detailIndex = spatialIndex(detailPaths.flatMap(({bounds}, index) => bounds.map(rect => ({index, rect}))));
        const defs = svg("defs", {}, board);
        installMarkers(defs, "", 1);
        const overviewDefs = svg("defs", {}, board);
        const world = svg("g", {id: "world"}, board);
        const camera = {x: 0, y: 0, scale: 1};
        let fitScale = 1;
        let fitStretchX = 1;
        let fitStretchY = 1;
        let isFitted = true;
        let frame = 0;
        let overviewScale = 0;
        let fitCamera;
        let fittedView;
        let packageView;
        let detailEdges;
        let preparationTime = 0;
        let anchoredTitle;
        let rendered;
        let viewport = {width: board.clientWidth, height: board.clientHeight};

        const children = new Map();
        for (const entry of [...packages, ...classifiers]) {
            const {parent} = entry.box;
            if (!children.has(parent)) children.set(parent, []);
            children.get(parent).push(entry);
        }

        const explicitPackages = new Set();
        for (const {from, to, explicit} of diagram.packageEdges) {
            if (!explicit) continue;
            for (const id of [from, to]) {
                for (let box = boxes.get(id); box && !explicitPackages.has(box.id); box = boxes.get(box.parent)) {
                    explicitPackages.add(box.id);
                }
            }
        }

        function viewAt(scale) {
            if (scale === fitScale && fittedView) return fittedView;
            if (packageView?.scale === scale) return packageView;
            const overviewLimit = Math.max(0.43, fitScale * 1.12);
            const overview = packages.length > 0 && scale < overviewLimit;
            const progress = Math.log(Math.max(scale, fitScale) / fitScale) / Math.log(overviewLimit / fitScale);
            const easing = overview ? Math.max(0, 1 - progress) : 0;
            const stretchX = fitStretchX ** easing;
            const stretchY = fitStretchY ** easing;
            const view = {scale, stretchX, stretchY, overview};
            const gap = (overview ? 6 : 3) / scale;

            function collapsed(entry) {
                return {...entry, heading: packageHeading(entry.box, view, null, measure, true), nested: null};
            }

            function pack(plans, bounds, obstacles, topLevel) {
                const expanded = plans.filter(plan => plan.nested);
                const occupied = [...obstacles, ...expanded.map(plan => plan.heading.frame)];
                for (const plan of expanded) {
                    if (!plan.compactAlternative) continue;
                    const slot = occupied.indexOf(plan.heading.frame);
                    const heading = plan.compactAlternative;
                    const position = freeFrame(heading.frame, bounds, occupied.filter((_, index) => index !== slot), gap);
                    if (!position) continue;
                    heading.frame = occupied[slot] = position;
                    plan.heading = heading;
                    plan.nested = null;
                }
                const compact = plans.filter(plan => !plan.nested && !plan.compactAlternative).sort((a, b) =>
                    b.heading.nameWidth - a.heading.nameWidth || a.index - b.index);
                const visible = [...expanded];
                const pending = [];
                function place(plan, frame) {
                    plan.heading.frame = frame;
                    occupied.push(frame);
                    visible.push(plan);
                }
                for (const plan of compact) {
                    const preferred = plan.heading.frame;
                    const frame = freeFrame(preferred, bounds, occupied, gap) ?? (topLevel ?
                        freeFrame(preferred, {...bounds, bottom: Infinity, right: Math.max(bounds.right,
                            bounds.left + (preferred.right - preferred.left) + gap)}, occupied, gap) : null);
                    if (frame) place(plan, frame);
                    else pending.push(plan);
                }
                for (const plan of pending) {
                    const title = Array.from(plan.heading.name);
                    let low = 3;
                    let high = title.length - 1;
                    let best;
                    let frame;
                    while (low <= high) {
                        const count = (low + high) >> 1;
                        const name = title.slice(0, count - 1).join("") + "…";
                        const heading = packageHeading(plan.box, view, null, measure, true, name);
                        const candidate = freeFrame(heading.frame, bounds, occupied, gap);
                        if (candidate) {
                            best = heading;
                            frame = candidate;
                            low = count + 1;
                        } else high = count - 1;
                    }
                    if (best) place({...plan, heading: best}, frame);
                }
                return visible;
            }

            function headingObstacles(parent) {
                const obstacles = [];
                for (let ancestor = parent; ancestor; ancestor = ancestor.parentHeading) obstacles.push(ancestor.content);
                return obstacles;
            }

            function planChildren(parent, parentHeading, bounds) {
                const entries = children.get(parent) ?? [];
                const obstacles = headingObstacles(parentHeading);
                if (!overview) obstacles.push(...entries.filter(entry => entry.rect).map(entry => entry.rect));
                const nested = entries.filter(entry => !entry.rect).map(entry => plan(entry, parentHeading));
                return pack(nested, bounds, obstacles, parent === null);
            }

            function plan(entry, parent) {
                const {box} = entry;
                let heading = packageHeading(box, view, parent, measure, false);
                const pinned = overview && explicitPackages.has(box.id);
                const nestedPackages = (children.get(box.id) ?? []).filter(entry => !entry.rect);
                const roomForChildren = !overview || !parent || box.width * box.height * stretchX * stretchY * scale ** 2 >=
                    Math.max(14000, 1600 * nestedPackages.length);
                const small = box.width * scale * stretchX < 58 || box.height * scale * stretchY < 28;
                if ((!heading.fits || (!overview && small)) && !pinned) return collapsed(entry);
                if (pinned) {
                    const forced = nestedPackages.filter(({box}) => explicitPackages.has(box.id)).map(({box}) =>
                        rectangle(box.x * stretchX, box.y * stretchY, box.width * stretchX, box.height * stretchY));
                    if (!heading.fits || forced.some(rect => overlaps(heading.content, rect))) {
                        const margin = 3 / scale;
                        const {left, right, top, bottom} = heading.frame;
                        const bounds = {left: left + margin, right: right - margin,
                            top: top + margin, bottom: bottom - margin};
                        const position = freeFrame(heading.content, bounds, [...forced, ...headingObstacles(parent)], margin);
                        if (position) {
                            heading.offsetX = position.left - heading.content.left;
                            heading.offsetY = position.top - heading.content.top;
                            heading.content = position;
                        } else {
                            const space = Math.min(bottom, ...forced.map(rect => rect.top)) - top;
                            heading = packageHeading(box, view, parent, measure, false, undefined, space);
                        }
                    }
                }
                const {left, right, top, bottom, bodyTop} = heading.frame;
                const bounds = {left: left + gap, top: (bodyTop ?? top) + gap, right: right - gap, bottom: bottom - gap};
                const nested = roomForChildren ? planChildren(box.id, heading, bounds) : pack(
                    nestedPackages.filter(({box}) => explicitPackages.has(box.id)).map(entry => plan(entry, heading)),
                    bounds, headingObstacles(heading), false);
                const compactAlternative = pinned && nested.length === 0 && heading.titleSize * scale < 9.5 ?
                    packageHeading(box, view, null, measure, true) : null;
                return {...entry, heading, nested, compactAlternative};
            }

            const {width, height} = diagram.bounds;
            const padX = Math.max(0, (viewport.width / scale - width * stretchX) / 2 - 16 / scale);
            const padY = Math.max(0, (viewport.height / scale - height * stretchY) / 2 - 16 / scale);
            const bounds = rectangle(-padX, -padY, width * stretchX + 2 * padX, height * stretchY + 2 * padY);
            const headings = new Map();
            const compact = new Set();
            const active = [];
            function display({box, index, heading, nested}) {
                headings.set(box.id, heading);
                active.push({box, index, rect: heading.frame});
                if (nested) nested.forEach(display);
                else compact.add(box.id);
            }
            planChildren(null, null, bounds).forEach(display);
            function state(box) {
                if (containers(box)) return compact.has(box.id) ? "collapsed" : headings.has(box.id) ? "visible" : "hidden";
                return !overview && (box.parent === null || (headings.has(box.parent) && !compact.has(box.parent))) ?
                    "visible" : "hidden";
            }
            const packageIndex = spatialIndex(active);
            const allExpanded = compact.size === 0 && active.length === packages.length;
            return packageView = {...view, state, headings, packageIndex, allExpanded};
        }

        function prepareEdges(view, labelScale, labelStroke, markerScale) {
            const {overview, state, headings, packageIndex, scale} = view;
            const routingScale = !overview && view.allExpanded ? 1 : scale;
            const frames = new Map();
            function frameFor(box) {
                if (!frames.has(box)) frames.set(box, headings.get(box.id)?.frame ??
                    rectangle(box.x, box.y, box.width, box.height));
                return frames.get(box);
            }
            const endpoints = new Map();
            function visibleEndpoint(id) {
                if (!endpoints.has(id)) {
                    let box = boxes.get(id);
                    while (box && state(box) === "hidden") box = overview ? boxes.get(box.parent) : null;
                    endpoints.set(id, box);
                }
                return endpoints.get(id);
            }
            const capacity = Math.max(12, Math.floor(viewport.width * viewport.height / 22000 *
                Math.sqrt(Math.max(1, scale / fitScale))));
            const liftInferred = overview && diagram.packageEdges.length > capacity * 2;
            const ancestry = new Map();
            function lineage(box) {
                if (!ancestry.has(box)) {
                    const path = [];
                    for (let parent = box; parent; parent = boxes.get(parent.parent)) path.push(parent);
                    ancestry.set(box, path.reverse());
                }
                return ancestry.get(box);
            }
            const pairKey = (from, to) => JSON.stringify([from, to]);
            const imports = [];
            const importPairs = new Set();
            if (!overview || (view !== fittedView && scale > fitScale)) {
                for (const edge of diagram.packageImports) {
                    const from = boxes.get(edge.from);
                    const to = boxes.get(edge.to);
                    if (state(from) === "hidden" || state(to) === "hidden") continue;
                    imports.push({edge, from, to, packageImport: true});
                    importPairs.add(pairKey(edge.from, edge.to));
                }
            }
            const inferred = new Map();
            const resolvedGroups = [];
            const explicit = new Set();
            for (const edge of overview ? diagram.packageEdges : view.allExpanded ? [] : diagram.edges) {
                let from = visibleEndpoint(edge.from);
                let to = visibleEndpoint(edge.to);
                if (!from || !to || (from === to && (overview || state(from) === "collapsed"))) continue;
                if (!overview || edge.explicit) {
                    if (overview) explicit.add(pairKey(from.id, to.id));
                    if (overview || state(from) === "collapsed" || state(to) === "collapsed") {
                        resolvedGroups.push({edge, from, to});
                    }
                    continue;
                }
                if (importPairs.has(pairKey(edge.from, edge.to))) continue;
                if (liftInferred) {
                    const a = lineage(from);
                    const b = lineage(to);
                    let at = 0;
                    while (at < Math.min(a.length, b.length) && a[at] === b[at]) at++;
                    from = a[at] ?? from;
                    to = b[at] ?? to;
                }
                const key = pairKey(from.id, to.id);
                if (importPairs.has(key)) continue;
                if (!inferred.has(key)) inferred.set(key, {edge, from, to, count: 0});
                inferred.get(key).count++;
            }
            resolvedGroups.push(...imports);
            for (const [key, link] of inferred) if (!explicit.has(key)) resolvedGroups.push(link);
            const markerMargin = 18 * markerScale;
            const candidates = spatialIndex(resolvedGroups.map(link => {
                const {edge, from, to} = link;
                const a = frameFor(from);
                const b = frameFor(to);
                const region = outset({left: Math.min(a.left, b.left), right: Math.max(a.right, b.right),
                    top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom)}, routePadding / routingScale);
                const labelMargin = Math.max(0, ...[edge.label, edge.multiplicity].filter(Boolean).map(label =>
                    (metrics(label, "meta").width + 30) * Math.max(1, labelScale) + labelStroke));
                const distance = Math.abs(a.left + a.right - b.left - b.right) +
                    Math.abs(a.top + a.bottom - b.top - b.bottom);
                return {...link, a, b, region, distance, rect: outset(region, Math.max(markerMargin, labelMargin))};
            }));
            const tracks = connectorTracks(routingScale);
            const labelFrames = [];
            const seeded = new Set();
            function* plan({edge, from, to, count, packageImport, a, b, region}) {
                if (!overview) {
                    for (const {index} of detailIndex(region)) {
                        if (seeded.has(index)) continue;
                        const path = detailPaths[index];
                        if (!detailVisible(view, path.edge)) continue;
                        seeded.add(index);
                        tracks.add(path.points);
                    }
                }
                let obstacles;
                if (overview || packageImport) {
                    const enclosing = new Set([null]);
                    for (const endpoint of [from, to]) {
                        for (let parent = boxes.get(endpoint.parent); parent; parent = boxes.get(parent.parent)) {
                            enclosing.add(parent.id);
                        }
                    }
                    const headingsInPath = [...enclosing].flatMap(id => headings.get(id)?.content ?? []);
                    obstacles = area => [
                        ...packageIndex(area).filter(({box}) => enclosing.has(box.parent) && !enclosing.has(box.id))
                            .map(({rect}) => rect),
                        ...headingsInPath.filter(rect => overlaps(area, rect)),
                        ...(overview ? [] : classifierIndex(area).filter(({box}) =>
                            enclosing.has(box.parent) && state(box) === "visible").map(({rect}) => rect))
                    ];
                }
                const labeled = (overview || packageImport) && edge.label;
                const points = yield* tracks.connect(a, b, labeled, obstacles, packageImport || edge.explicit, region);
                if (points.length < 2) return null;
                const resolved = {...edge, from: from.id, to: to.id, points, count};
                const labels = edgeLabels(resolved, metrics, labelScale, labelStroke, obstacles && (area =>
                    obstacles(area).some(rect => overlaps(area, rect)) || labelFrames.some(rect => overlaps(area, rect))));
                if (overview) labelFrames.push(...labels.map(({rect}) => rect));
                const path = {edge: resolved, points, labels};
                return {...path, bounds: edgeBounds(path, markerMargin)};
            }
            return {candidates, capacity, plan, labelScale, labelStroke, markerScale};
        }

        function detailVisible(view, edge) {
            return view.state(boxes.get(edge.from)) === "visible" && view.state(boxes.get(edge.to)) === "visible";
        }

        function edgeView(view) {
            const {overview, scale} = view;
            const labelScale = overview ? 1.1 / scale : 1;
            const labelStroke = overview ? 3 / scale : 3;
            const markerScale = overview ? Math.max(1, 0.85 / scale) : 1;
            return view.edges ??= !overview && view.allExpanded ? (detailEdges ??= prepareEdges(view, 1, 3, 1)) :
                prepareEdges(view, labelScale, labelStroke, markerScale);
        }

        function visibleRoutes(edges, area, scale) {
            const {candidates, capacity, plan} = edges;
            let work = edges.work;
            if (!work || Object.keys(area).some(key => area[key] !== work.area[key])) {
                const required = [];
                const inferred = [];
                for (const link of candidates(area)) {
                    if (link.count) inferred.push(link);
                    else {
                        const {a, b, edge, distance} = link;
                        const relevance = Number(Boolean(edge.explicit)) * 4 + Number(overlaps(a, area)) +
                            Number(overlaps(b, area)) - Math.min(0.9, distance * scale / 8000);
                        required.push({link, relevance});
                    }
                }
                required.sort((a, b) => b.relevance - a.relevance);
                const ports = new Map();
                const nextInferred = [];
                for (let i = 0; i < Math.min(capacity * 2, inferred.length); i++) {
                    let best = i;
                    let priority = -Infinity;
                    for (let j = i; j < inferred.length; j++) {
                        const {from, to, count, distance} = inferred[j];
                        const used = (ports.get(from) ?? 0) + (ports.get(to) ?? 0);
                        const score = Math.log1p(count) - used * 0.7 - distance * scale / 1200;
                        if (score <= priority) continue;
                        priority = score;
                        best = j;
                    }
                    [inferred[i], inferred[best]] = [inferred[best], inferred[i]];
                    const link = inferred[i];
                    nextInferred.push(link);
                    for (const box of [link.from, link.to]) ports.set(box, (ports.get(box) ?? 0) + 1);
                }
                work = edges.work = {area, links: [], cursor: 0, inferred: 0, paths: []};
                for (const {link} of required) {
                    if (link.path === undefined) work.links.push(link);
                    else if (link.path?.bounds.some(rect => overlaps(area, rect))) work.paths.push(link.path);
                }
                work.links.push(...nextInferred);
            }
            const deadline = performance.now() + 6;
            while (work.cursor < work.links.length && performance.now() < deadline) {
                const link = work.links[work.cursor];
                if (link.count && work.inferred >= capacity) {
                    work.cursor = work.links.length;
                    break;
                }
                if (link.path === undefined) {
                    work.job ??= plan(link);
                    const step = work.job.next();
                    if (!step.done) continue;
                    link.path = step.value;
                    work.job = undefined;
                }
                if (link.path?.bounds.some(rect => overlaps(area, rect))) {
                    work.paths.push(link.path);
                    if (link.count) work.inferred++;
                }
                work.cursor++;
            }
            if (work.cursor < work.links.length) scheduleDraw();
            return work.paths;
        }

        function draw() {
            frame = 0;
            const started = performance.now();
            const {scale, x, y} = camera;
            const {width, height} = viewport;
            const view = viewAt(scale);
            const {overview, state, headings} = view;
            const area = rectangle(-x / scale, -y / scale, width / scale, height / scale);
            const anchor = anchoredTitle && overlaps(area, anchoredTitle.heading.frame) ? anchoredTitle : undefined;
            const edges = edgeView(view);
            const {labelScale, labelStroke, markerScale} = edges;
            const routes = visibleRoutes(edges, area, scale);
            if (rendered?.view === view && rendered.scale === scale && rendered.x === x && rendered.y === y &&
                rendered.routes === routes && rendered.routeCount === routes.length && rendered.anchorHeading === anchor?.heading) return;
            const close = scale >= Math.max(0.96, fitScale * 1.65);
            if (overview && markerScale !== overviewScale) {
                overviewScale = markerScale;
                overviewDefs.replaceChildren();
                installMarkers(overviewDefs, "-overview", markerScale);
            }
            board.dataset.detail = overview ? "far" : close ? "close" : "middle";
            world.setAttribute("transform", "translate(" + x + " " + y + ") scale(" + scale + ")");
            const layers = [svg("g"), svg("g"), svg("g"), svg("g")];
            let drawn = 0;
            const fixed = overview ? [] : [...new Set(detailIndex(area).map(({index}) => index))]
                .sort((a, b) => a - b).map(index => detailPaths[index]).filter(({edge}) => detailVisible(view, edge));
            const paths = [...fixed, ...routes].map(path =>
                ({...path, labels: path.labels.filter(({rect}) => overlaps(area, rect))}));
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
            let anchorText;
            if (anchor) {
                const {box, heading} = anchor;
                anchorText = packageTitle(packageTitleGroup(layers[3], box, heading), heading, "collapsed-title", true);
                drawn++;
            }
            world.replaceChildren(...layers);
            rendered = {view, scale, x, y, anchorText, anchorHeading: anchor?.heading, routes, routeCount: routes.length};
            const percentage = scale * 100;
            zoom.value = (percentage >= 10 ? percentage.toFixed(0) : Number(percentage.toPrecision(2))) + "%";
            stats.textContent = diagram.boxes.length + " elements · " + drawn + " shapes · " +
                (preparationTime + performance.now() - started).toFixed(1) + " ms";
            preparationTime = 0;
        }

        function scheduleDraw() {
            if (!frame) frame = requestAnimationFrame(draw);
        }

        function planFit() {
            const {width, height} = viewport;
            const bounds = diagram.bounds;
            const margin = 2 * Math.min(28, width / 12, height / 12);
            packageView = fittedView = undefined;
            fitScale = Math.max(0.000001, Math.min(1, (width - margin) / bounds.width, (height - margin) / bounds.height));
            const overview = packages.length > 0 && fitScale < 0.43;
            fitStretchX = overview ? Math.min(5, (width - margin) / bounds.width / fitScale) : 1;
            fitStretchY = overview ? Math.min(5, (height - margin) / bounds.height / fitScale) : 1;
            fittedView = viewAt(fitScale);
            packageView = undefined;
            const scene = {left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity};
            function include(rect) {
                scene.left = Math.min(scene.left, rect.left);
                scene.top = Math.min(scene.top, rect.top);
                scene.right = Math.max(scene.right, rect.right);
                scene.bottom = Math.max(scene.bottom, rect.bottom);
            }
            for (const {frame} of fittedView.headings.values()) include(frame);
            for (const {box, rect} of classifiers) {
                if (fittedView.state(box) === "visible") include(rect);
            }
            if (!fittedView.overview) {
                for (const {edge, bounds} of detailPaths) {
                    if (detailVisible(fittedView, edge)) bounds.forEach(include);
                }
            }
            const padding = Math.min(routePadding, margin / 2);
            fitScale = Math.min(fitScale, (width - 2 * padding) / (scene.right - scene.left),
                (height - 2 * padding) / (scene.bottom - scene.top));
            return {scale: fitScale, x: (width - (scene.left + scene.right) * fitScale) / 2,
                y: (height - (scene.top + scene.bottom) * fitScale) / 2};
        }

        function fit() {
            const started = performance.now();
            fitCamera ??= planFit();
            Object.assign(camera, fitCamera);
            anchoredTitle = undefined;
            isFitted = true;
            preparationTime += performance.now() - started;
            scheduleDraw();
        }

        function pan(dx, dy) {
            camera.x += dx;
            camera.y += dy;
            anchoredTitle = undefined;
            isFitted = false;
            scheduleDraw();
        }

        function retainTitle(box, oldHeading, view) {
            const {name, summary} = oldHeading;
            const titleSize = Math.max(9.5, oldHeading.titleSize * rendered.scale) / view.scale;
            const nameWidth = oldHeading.nameWidth * titleSize / oldHeading.titleSize;
            const inset = 3 / view.scale;
            const nameY = inset + titleSize / 2;
            const left = (oldHeading.frame.left + oldHeading.offsetX) * view.stretchX / rendered.view.stretchX;
            const top = (oldHeading.frame.top + oldHeading.offsetY) * view.stretchY / rendered.view.stretchY;
            const preferred = rectangle(left, top, nameWidth + 2 * inset, 2 * nameY);
            const bounds = {left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity};
            const occupied = [...view.headings].map(([id, title]) =>
                view.state(boxes.get(id)) === "collapsed" ? title.frame : title.content);
            const frame = freeFrame(preferred, bounds, occupied, inset);
            const heading = {name, summary, titleSize, nameWidth, nameY, inset, frame, offsetX: 0, offsetY: 0};
            anchoredTitle = {box, heading};
            return heading;
        }

        function zoomAt(before, after, factor, title) {
            const next = Math.min(5, Math.max(Math.min(0.025, fitScale / 2), camera.scale * factor));
            if (next === camera.scale && before.x === after.x && before.y === after.y) return;
            const started = performance.now();
            const previous = viewAt(camera.scale);
            const box = title && boxes.get(title.parentNode.dataset.element);
            const oldHeading = box && (rendered?.anchorText === title ? rendered.anchorHeading :
                rendered?.view.headings.get(box.id));
            const view = viewAt(next);
            anchoredTitle = undefined;
            let heading = box && view.headings.get(box.id);
            if (oldHeading && (!heading || (heading.name !== oldHeading.name && heading.name !== box.name.toUpperCase()))) {
                heading = retainTitle(box, oldHeading, view);
            }
            let x = (before.x - camera.x) * (view.stretchX * next) / (previous.stretchX * camera.scale);
            let y = (before.y - camera.y) * (view.stretchY * next) / (previous.stretchY * camera.scale);
            if (oldHeading && heading) {
                const offset = (before.x - rendered.x) / rendered.scale - oldHeading.frame.left -
                    oldHeading.offsetX - oldHeading.inset;
                const fraction = Math.max(0, Math.min(1, offset / oldHeading.nameWidth));
                x = (heading.frame.left + heading.offsetX + heading.inset + fraction * heading.nameWidth) * next;
                const oldCenter = rendered.y + (oldHeading.frame.top + oldHeading.offsetY + oldHeading.nameY) * rendered.scale;
                const offsetY = (before.y - oldCenter) / (oldHeading.titleSize * rendered.scale);
                y = (heading.frame.top + heading.offsetY + heading.nameY + offsetY * heading.titleSize) * next;
            }
            camera.x = after.x - x;
            camera.y = after.y - y;
            camera.scale = next;
            isFitted = false;
            preparationTime += performance.now() - started;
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
            const previous = viewport;
            if (!next.width || !next.height || (next.width === previous.width && next.height === previous.height)) return;
            viewport = next;
            fitCamera = packageView = undefined;
            if (isFitted) fit();
            else pan((next.width - previous.width) / 2, (next.height - previous.height) / 2);
        }).observe(board);
        preparationTime = performance.now() - started;
        fit();
    }

    Promise.allSettled([document.fonts.load('11px "JetBrains Mono"'), document.fonts.load('700 12px "JetBrains Mono"')])
        .then(start);
})();
