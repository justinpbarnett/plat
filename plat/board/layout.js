(() => {
    "use strict";

    const TAB_HEIGHT = 30;
    const MEMBER_STEP = 16;
    const MEMBER_LIMIT = 8;
    const LAYER_LIMIT = 10;
    const LANDSCAPE = 1.55;
    const ITEM_GAP = 20;
    const TRACK_STEP = 3;
    const BOUNDARY_STEP = 2;
    const PORT_STEP = 3;
    const KINDS = new Set([
        "generalization", "realization", "composition", "aggregation", "association", "dependency"
    ]);
    const RANK_PRIORITY = ["generalization", "realization", "composition", "aggregation", "dependency", "association"];
    const REVERSE_RANK = new Set(["generalization", "realization"]);

    function shorten(text, width, measure) {
        if (measure(text) <= width) return text;
        if (measure("…") > width) return "";
        const characters = Array.from(text);
        let low = 0;
        let high = characters.length;
        while (low < high) {
            const middle = Math.ceil((low + high) / 2);
            if (measure(characters.slice(0, middle).join("") + "…") <= width) low = middle;
            else high = middle - 1;
        }
        return characters.slice(0, low).join("") + "…";
    }

    function shown(value, show) {
        const reason = value.hidden === "test" ? "tests" : value.hidden;
        return !reason || show[reason] === true;
    }

    function memberLine(member) {
        const typed = value => value.name + (value.type ? ": " + value.type : "");
        const parameters = (member.params ?? []).map(typed).join(", ");
        const name = member.name + (member.kind === "method" ? "(" + parameters + ")" : "");
        const text = (member.visibility ?? "+") + " " + typed({name, type: member.type});
        return {text, static: member.static, abstract: member.abstract};
    }

    function sizeClassifier(box, measure, show) {
        const groups = [[], []];
        for (const member of box.members ?? []) {
            if (shown(member, show)) groups[Number(member.kind === "method")].push(member);
        }
        const stereotypes = new Set(box.stereotypes ?? []);
        if (box.kind !== "class") stereotypes.add(box.kind);
        box.stereotype = [...stereotypes].map(value => "«" + value + "»").join(" ");
        box.counts = groups.map(group => group.length);
        box.compartments = groups.map(group => {
            const lines = group.slice(0, MEMBER_LIMIT).map(memberLine);
            const remaining = group.length - lines.length;
            if (remaining) lines.push({text: "… " + remaining + " more", more: true});
            return lines;
        });
        const nameStyle = box.abstract ? "abstractName" : "name";
        const lineStyle = line => line.abstract ? "abstractMember" : "member";
        const widest = Math.max(
            measure(box.name, nameStyle), measure(box.stereotype, "meta"),
            ...box.compartments.flat().map(line => measure(line.text, lineStyle(line)))
        );
        box.width = Math.min(360, Math.max(160, Math.ceil(widest + 24)));
        box.title = shorten(box.name, box.width - 24, value => measure(value, nameStyle));
        box.stereotype = shorten(box.stereotype, box.width - 24, value => measure(value, "meta"));
        box.headerHeight = 50;
        box.compartmentHeights = box.compartments.map(lines => Math.max(20, lines.length * MEMBER_STEP + 12));
        box.height = box.headerHeight + box.compartmentHeights.reduce((sum, height) => sum + height, 0);
        for (const line of box.compartments.flat()) {
            line.text = shorten(line.text, box.width - 24, value => measure(value, lineStyle(line)));
        }
    }

    function buildTree(elements, overlay, show) {
        const root = {id: null, children: [], ranks: [], joins: [], branches: [], ports: []};
        const boxes = new Map();
        const hidden = new Set(overlay.hidden ?? []);
        for (const component of overlay.components ?? []) {
            if (hidden.has(component.id)) {
                for (const id of component.packages) hidden.add(id);
            }
        }
        const roles = overlay.roles ?? {};

        function add(id) {
            if (id == null) return root;
            if (boxes.has(id)) return boxes.get(id);
            boxes.set(id, null);
            const element = Object.hasOwn(elements, id) ? elements[id] : null;
            if (!element || hidden.has(id) || !shown(element, show)) return null;
            const parent = add(element.parent);
            if (!parent) return null;
            const box = {
                ...element, id, parent, children: element.kind === "package" ? [] : null,
                ranks: [], joins: [], branches: [], ports: [],
                role: Object.hasOwn(roles, id) ? roles[id] : ""
            };
            parent.children.push(box);
            boxes.set(id, box);
            return box;
        }

        for (const id of Object.keys(elements)) add(id);
        const grouped = new Set();
        for (const component of overlay.components ?? []) {
            if (hidden.has(component.id) || boxes.has(component.id)) continue;
            const packages = component.packages.map(id => boxes.get(id))
                .filter(box => box?.kind === "package" && !grouped.has(box));
            if (!packages.length) continue;
            const parent = packages[0].parent;
            const siblings = packages.filter(box => box.parent === parent);
            const box = {
                id: component.id, kind: "component", name: component.name,
                role: Object.hasOwn(roles, component.id) ? roles[component.id] : component.role ?? "",
                parent, children: siblings, ranks: [], joins: [], branches: [], ports: []
            };
            const members = new Set(siblings);
            parent.children = parent.children.filter(child => !members.has(child));
            parent.children.push(box);
            for (const child of siblings) {
                child.parent = box;
                grouped.add(child);
            }
            boxes.set(box.id, box);
        }

        return {root, boxes};
    }

    function ancestors(box) {
        const path = [];
        for (let parent = box; parent; parent = parent.parent) path.push(parent);
        return path;
    }

    function port(box) {
        const result = {box};
        box.ports.push(result);
        return result;
    }

    function rankDependency(source, target, record) {
        const from = ancestors(source);
        const to = ancestors(target);
        let parent = null;
        while (from.length && to.length && from.at(-1) === to.at(-1)) {
            parent = from.pop();
            to.pop();
        }
        if (parent && from.length && to.length) {
            parent.ranks.push({edge: {record}, ports: [{box: from.at(-1)}, {box: to.at(-1)}]});
        }
    }

    function connect(record, from, to) {
        const edge = {record, from, to, arms: [[], []]};
        const paths = [ancestors(from), ancestors(to)];
        const indices = paths.map(path => path.length - 1);
        let scope;
        while (indices[0] >= 0 && indices[1] >= 0 && paths[0][indices[0]] === paths[1][indices[1]]) {
            scope = paths[0][indices[0]];
            indices[0]--;
            indices[1]--;
        }
        if (from === to) {
            scope = from.parent;
            indices.fill(0);
        }

        const slots = paths.map((path, side) => indices[side] < 0 ? null : port(path[indices[side]]));
        if (slots.every(Boolean)) {
            edge.join = {edge, ports: slots};
            scope.joins.push(edge.join);
        }
        for (const [side, path] of paths.entries()) {
            let outer = slots[side];
            if (!outer) continue;
            if (!edge.join) {
                const branch = {inner: outer, outer: null};
                scope.branches.push(branch);
                edge.arms[side].push(branch);
            }
            for (let index = indices[side] - 1; index >= 0; index--) {
                const inner = port(path[index]);
                const branch = {inner, outer};
                outer.box.branches.push(branch);
                edge.arms[side].push(branch);
                outer = inner;
            }
        }
        return edge;
    }

    function buildEdges(model, boxes) {
        const detail = [];
        const overview = [];
        const imports = [];
        const packagePairs = new Map();
        const records = [
            ...(model.facts?.relationships ?? []),
            ...(model.overlay?.links ?? [])
        ];
        const factsLength = model.facts?.relationships?.length ?? 0;
        const nearestPackage = box => {
            while (box && box.kind !== "package") box = box.parent;
            return box?.kind === "package" ? box : null;
        };
        for (const [index, record] of records.entries()) {
            const from = boxes.get(record.from);
            const to = boxes.get(record.to);
            if (!from || !to || !KINDS.has(record.kind)) continue;
            const packageDependency = record.kind === "dependency" &&
                from.kind === "package" && to.kind === "package";
            const explicit = index >= factsLength;
            if (packageDependency && !explicit) {
                if (from !== to) imports.push(record);
            } else detail.push(connect({...record, explicit}, from, to));
            if (record.kind !== "dependency") continue;
            const source = nearestPackage(from);
            const target = nearestPackage(to);
            if (!source || !target || source === target) continue;
            const key = JSON.stringify([source.id, target.id]);
            if (!packagePairs.has(key)) packagePairs.set(key, {source, target, links: []});
            if (explicit) packagePairs.get(key).links.push(record);
        }
        for (const {source, target, links} of packagePairs.values()) {
            const records = links.length ? links.map(link => ({...link, explicit: true})) : [{kind: "dependency"}];
            for (const record of records) {
                rankDependency(source, target, record);
                overview.push({...record, from: source.id, to: target.id});
            }
        }
        return {detail, overview, imports};
    }

    function reaches(start, finish, outgoing) {
        const pending = [start];
        const seen = new Set(pending);
        while (pending.length) {
            for (const next of outgoing.get(pending.pop())) {
                if (next === finish) return true;
                if (seen.has(next)) continue;
                seen.add(next);
                pending.push(next);
            }
        }
        return false;
    }

    function assignLayers(items, joins) {
        const outgoing = new Map(items.map(item => [item, new Set()]));
        const incoming = new Map(items.map(item => [item, 0]));
        const candidates = new Map(items.map(item => [item, new Set()]));
        const deferred = new Map(items.map(item => [item, new Set()]));
        const connected = new Set();
        const ordered = [...joins].sort((a, b) =>
            RANK_PRIORITY.indexOf(a.edge.record.kind) - RANK_PRIORITY.indexOf(b.edge.record.kind));
        for (const {edge, ports: [first, second]} of ordered) {
            if (first.box === second.box) continue;
            const [above, below] = REVERSE_RANK.has(edge.record.kind) ? [second.box, first.box] : [first.box, second.box];
            candidates.get(above).add(below);
        }
        const cyclic = new Map(items.map(item => [item, new Set()]));
        for (const [from, targets] of candidates) {
            for (const to of targets) {
                if (cyclic.get(from).has(to) || !reaches(to, from, candidates)) continue;
                cyclic.get(from).add(to);
                cyclic.get(to).add(from);
            }
        }
        for (const {edge, ports} of ordered) {
            const [first, second] = ports.map(slot => slot.box);
            if (first === second) continue;
            const [above, below] = REVERSE_RANK.has(edge.record.kind) ? [second, first] : [first, second];
            connected.add(above);
            connected.add(below);
            if (edge.record.kind === "dependency" && !edge.record.explicit &&
                (above.children || below.children) && cyclic.get(above).has(below)) {
                deferred.get(above).add(below);
                continue;
            }
            const targets = outgoing.get(above);
            if (targets.has(below) || reaches(below, above, outgoing)) continue;
            targets.add(below);
            incoming.set(below, incoming.get(below) + 1);
        }

        const ranks = new Map();
        const ready = items.filter(item => connected.has(item) && incoming.get(item) === 0);
        for (const item of ready) {
            const rank = ranks.get(item) ?? 0;
            for (const next of outgoing.get(item)) {
                ranks.set(next, Math.max(ranks.get(next) ?? 0, rank + 1));
                const remaining = incoming.get(next) - 1;
                incoming.set(next, remaining);
                if (!remaining) ready.push(next);
            }
        }

        const dependencyCount = [...deferred.values()].reduce((sum, targets) => sum + targets.size, 0);
        const rankLimit = dependencyCount > items.length ? Math.max(2, ...ranks.values()) : Infinity;
        const remainingRanks = new Map();
        const predecessors = new Map(items.map(item => [item, new Set()]));
        for (let index = ready.length - 1; index >= 0; index--) {
            const item = ready[index];
            for (const next of outgoing.get(item)) {
                remainingRanks.set(item, Math.max(remainingRanks.get(item) ?? 0, (remainingRanks.get(next) ?? 0) + 1));
                predecessors.get(next).add(item);
            }
        }

        function extendRanks(item, rank, values, neighbors) {
            if ((values.get(item) ?? 0) >= rank) return;
            values.set(item, rank);
            for (const next of neighbors.get(item)) extendRanks(next, rank + 1, values, neighbors);
        }

        for (const [above, targets] of deferred) {
            for (const below of targets) {
                const rank = (ranks.get(above) ?? 0) + 1;
                const remaining = remainingRanks.get(below) ?? 0;
                if (outgoing.get(above).has(below) || rank + remaining > rankLimit || reaches(below, above, outgoing)) continue;
                outgoing.get(above).add(below);
                predecessors.get(below).add(above);
                extendRanks(below, rank, ranks, outgoing);
                extendRanks(above, remaining + 1, remainingRanks, predecessors);
            }
        }

        const levels = [];
        for (const item of ready) (levels[ranks.get(item) ?? 0] ??= []).push(item);
        return {levels, isolated: items.filter(item => !connected.has(item))};
    }

    function chunks(items, limit) {
        const rows = [];
        for (let index = 0; index < items.length; index += limit) {
            rows.push(items.slice(index, index + limit));
        }
        return rows;
    }

    function isolatedRows(items, right) {
        if (!items.length) return [];
        let best;
        let cost = Infinity;
        for (let columns = 1; columns <= Math.min(items.length, LAYER_LIMIT); columns++) {
            const rows = chunks(items, columns);
            const cross = Math.max(...rows.map(row => row.reduce((sum, box) => sum +
                (right ? box.height : box.width) + ITEM_GAP, 0)));
            const main = rows.reduce((sum, row) => sum + Math.max(...row.map(box => right ? box.width : box.height)) +
                ITEM_GAP, 0);
            const width = right ? main : cross;
            const height = right ? cross : main;
            const score = Math.max(width / LANDSCAPE, height) + 0.1 * (width / LANDSCAPE + height);
            if (score >= cost) continue;
            cost = score;
            best = rows;
        }
        return best;
    }

    function packedRows(levels, isolated, mainSize, wrapAt, measureRow) {
        const bySize = (a, b) => mainSize(b) - mainSize(a);
        const rows = levels.flatMap(level => level.length > LAYER_LIMIT ? chunks([...level].sort(bySize), wrapAt) : [level]);
        const unplaced = [];
        let width = Math.max(0, ...rows.map(measureRow));
        for (const box of [...isolated].sort(bySize)) {
            const span = measureRow([box]);
            let best;
            let cost = Infinity;
            for (const row of rows) {
                if (row.length >= LAYER_LIMIT) continue;
                const used = measureRow(row);
                const growth = Math.max(0, used + span - width);
                const depth = Math.max(0, mainSize(box) - Math.max(...row.map(mainSize)));
                const score = depth + growth / 2 + used * 0.001;
                if (score >= cost || score >= mainSize(box)) continue;
                best = row;
                cost = score;
            }
            if (best) {
                best.push(box);
                width = Math.max(width, measureRow(best));
            } else unplaced.push(box);
        }
        return {rows, unplaced};
    }

    function sweep(rows, forward) {
        const step = forward ? 1 : -1;
        for (let index = forward ? 1 : rows.length - 2; index >= 0 && index < rows.length; index += step) {
            const neighbor = rows[index - step];
            const positions = new Map(neighbor.map((item, position) => [item, position]));
            const average = (item, position) => {
                const adjacent = forward ? item.previous : item.next;
                return adjacent.length ?
                    adjacent.reduce((sum, other) => sum + positions.get(other), 0) / adjacent.length :
                    position * neighbor.length / rows[index].length;
            };
            rows[index] = rows[index].map((item, position) => ({item, score: average(item, position)}))
                .sort((a, b) => a.score - b.score).map(entry => entry.item);
        }
    }

    function spread(intervals, clearance) {
        const ends = [];
        for (const interval of [...intervals].sort((a, b) => a.start - b.start || a.end - b.end)) {
            const next = ends.findIndex(end => end + clearance <= interval.start);
            interval.lane = next < 0 ? ends.length : next;
            ends[interval.lane] = interval.end;
        }
        return ends.length;
    }

    function crossTracks(rows, right) {
        const gapPorts = Array.from({length: rows.length + 1}, () => new Set());
        for (const item of rows.flat()) {
            const box = item.box;
            if (!box) {
                item.cross = crossTrack(item.cross, item.cross - ITEM_GAP / 3,
                    item.cross + ITEM_GAP / 3, [gapPorts[item.row], gapPorts[item.row + 1]]);
                continue;
            }
            const span = right ? box.height : box.width;
            for (const far of [false, true]) {
                const ports = box.ports.filter(slot => Boolean(slot.far) === far);
                const packageTab = box.kind === "package";
                const start = right && packageTab && far ? TAB_HEIGHT : 0;
                const end = !right && packageTab && !far ? box.tabWidth : span;
                const inset = Math.min(12, (end - start) / 4);
                for (const [index, slot] of ports.entries()) {
                    const cross = item.cross + start + inset +
                        (end - start - 2 * inset) * (index + 1) / (ports.length + 1);
                    slot.cross = crossTrack(cross, item.cross + start + inset, item.cross + end - inset,
                        [gapPorts[item.row + Number(far)]]);
                }
            }
        }
    }

    function routeStep(lanes, spacing) {
        return Math.max(1, Math.min(spacing, 48 / Math.max(1, lanes)));
    }

    function arrange(container, measure, right, landscape, minimumBreadth = 0, ranked) {
        const crossSize = box => right ? box.height : box.width;
        const mainSize = box => right ? box.width : box.height;
        const {levels, isolated} = ranked ??= assignLayers(container.children, [...container.joins, ...container.ranks]);
        const measureRow = row => row.reduce((size, box) => size + crossSize(box) + ITEM_GAP, 0);
        let packing;
        let cost = Infinity;
        const wrap = levels.some(level => level.length > LAYER_LIMIT);
        for (let limit = LAYER_LIMIT; limit >= (wrap ? 2 : LAYER_LIMIT); limit--) {
            const {rows, unplaced} = packedRows(levels, isolated, mainSize, limit, measureRow);
            const candidate = [...rows, ...isolatedRows([...unplaced].sort((a, b) => mainSize(b) - mainSize(a)), right)];
            const cross = Math.max(0, ...candidate.map(measureRow));
            const main = candidate.reduce((size, row) => size + Math.max(...row.map(mainSize)) + 36, 0);
            const width = right ? main : cross;
            const height = right ? cross : main;
            const aspect = right ? 1.25 : LANDSCAPE;
            const score = Math.max(width / aspect, height) + 0.15 * (width / aspect + height);
            if (score >= cost) continue;
            cost = score;
            packing = candidate;
        }
        const rows = packing.map((row, index) => row.map(box => {
            const item = {box, row: index, previous: [], next: []};
            box.item = item;
            return item;
        }));
        const gaps = Array.from({length: rows.length + 1}, () => []);
        const longConnections = [];
        for (const join of container.joins) {
            const [first, last] = join.ports.map(slot => slot.box.item);
            const forward = first.row < last.row;
            const low = forward ? first : last;
            const high = forward ? last : first;
            const [departure, arrival] = forward ? join.ports : [...join.ports].reverse();
            departure.far = low.row !== high.row;
            join.departure = departure;
            join.arrival = arrival;
            join.forward = forward;
            const useGutter = high.row - low.row > 3;
            const chain = [low];
            for (let row = low.row + 1; row < high.row; row++) {
                const dummy = {row, previous: [], next: [], orderingOnly: useGutter};
                rows[row].push(dummy);
                chain.push(dummy);
            }
            chain.push(high);
            join.tracks = [];
            for (let index = 1; index < chain.length; index++) {
                const before = chain[index - 1];
                const after = chain[index];
                if (!useGutter || index === 1 || index === chain.length - 1) {
                    const track = {dummy: after.box ? null : after};
                    gaps[after.row].push(track);
                    join.tracks.push(track);
                }
                if (after.row !== before.row) {
                    before.next.push(after);
                    after.previous.push(before);
                }
            }
            if (useGutter) {
                join.gutter = {start: low.row + 1, end: high.row};
                longConnections.push(join.gutter);
            }
        }
        for (const branch of container.branches) {
            branch.track = {};
            gaps[branch.inner.box.item.row].push(branch.track);
        }
        for (let pass = 0; pass < 4; pass++) sweep(rows, pass % 2 === 0);
        for (const [index, row] of rows.entries()) rows[index] = row.filter(item => !item.orderingOnly);

        const sizeOfRow = row => measureRow(row.flatMap(item => item.box ? [item.box] : [])) +
            (row.filter(item => !item.box).length - 1) * ITEM_GAP;
        const isRoot = container.id === null;
        const titleWidth = isRoot ? 0 : Math.ceil(measure(container.name, "meta") * 1.18) + 26;
        container.tabWidth = Math.max(96, titleWidth);
        const minimumWidth = isRoot ? 1 : Math.max(176, Math.min(360, titleWidth + 32));
        const minimumHeight = isRoot ? 1 : 98;
        const crossStart = !isRoot && right ? 56 : 18;
        const mainStart = !isRoot && !right ? 56 : 18;
        const boundaryStep = routeStep(container.branches.length, BOUNDARY_STEP);
        const boundarySpace = container.branches.length ? 16 + container.branches.length * boundaryStep : 0;
        const breadth = Math.max(
            (right ? minimumHeight : minimumWidth) - crossStart - 18 - 2 * boundarySpace,
            minimumBreadth, ...rows.map(sizeOfRow)
        );
        const gutterLanes = spread(longConnections, 1);
        const gutterStart = crossStart + boundarySpace + breadth;
        const gutterStep = routeStep(gutterLanes, TRACK_STEP);
        const gutterSpace = gutterLanes ? 12 + gutterLanes * gutterStep : 0;
        for (const [index, row] of rows.entries()) {
            const alignment = minimumBreadth && rows.length > 1 ? index / (rows.length - 1) : 0.5;
            let cross = crossStart + boundarySpace + (breadth - sizeOfRow(row)) * alignment;
            for (const item of row) {
                item.cross = cross;
                cross += (item.box ? crossSize(item.box) : 0) + ITEM_GAP;
            }
        }
        crossTracks(rows, right);

        for (const join of container.joins) {
            let cross = join.departure.cross;
            for (const [index, track] of join.tracks.entries()) {
                const intermediate = join.gutter ? gutterStart + 6 + join.gutter.lane * gutterStep : track.dummy?.cross;
                const next = index < join.tracks.length - 1 ? intermediate : join.arrival.cross;
                track.start = Math.min(cross, next);
                track.end = Math.max(cross, next);
                track.cross = next;
                cross = next;
            }
        }
        for (const {track} of container.branches) {
            track.start = 0;
            track.end = gutterStart + gutterSpace + boundarySpace + 18;
        }

        let main = mainStart + boundarySpace;
        function placeGap(index) {
            const tracks = gaps[index];
            const lanes = spread(tracks, 6);
            const step = routeStep(lanes, TRACK_STEP);
            for (const track of tracks) track.main = main + 18 + track.lane * step;
            main += lanes ? 36 + (lanes - 1) * step : 20;
        }

        if (rows.length) {
            for (const [index, row] of rows.entries()) {
                placeGap(index);
                let thickest = 0;
                for (const item of row) {
                    item.main = main;
                    if (item.box) {
                        const box = item.box;
                        box.local = right ? {x: main, y: item.cross} : {x: item.cross, y: main};
                        thickest = Math.max(thickest, mainSize(box));
                    }
                }
                main += thickest;
            }
            placeGap(rows.length);
        }
        const width = gutterStart + gutterSpace + 18 + boundarySpace;
        const length = Math.max(right ? minimumWidth : minimumHeight, main + boundarySpace + 18);
        if (landscape && !minimumBreadth && rows.length > 1 && width < length) {
            return arrange(container, measure, right, false, breadth + LANDSCAPE * length - width, ranked);
        }
        container.width = right ? length : width;
        container.height = right ? width : length;
        container.tabWidth = Math.min(container.tabWidth, container.width);
        container.plan = {right, rows, gaps, crossStart, mainStart, boundaryStep};
    }

    function widestTrack(preferred, start, end, gaps) {
        const occupied = [...new Set(gaps.flatMap(gap => [...gap]))].sort((a, b) => a - b);
        if (!occupied.length) return preferred;
        let best = preferred;
        let clearance = -Infinity;
        for (let index = 0; index <= occupied.length; index++) {
            const left = occupied[index - 1] ?? -Infinity;
            const right = occupied[index] ?? Infinity;
            if (right < start || left > end) continue;
            const middle = !index ? start : index === occupied.length ? end : (left + right) / 2;
            const candidate = Math.max(start, Math.min(end, middle));
            const distance = Math.min(candidate - left, right - candidate);
            if (distance < clearance || distance === clearance &&
                Math.abs(candidate - preferred) >= Math.abs(best - preferred)) continue;
            best = candidate;
            clearance = distance;
        }
        return best;
    }

    function boundaryTrack(preferred, used) {
        const position = [...used].some(value => Math.abs(value - preferred) < 1) ?
            widestTrack(preferred, preferred - 0.5, preferred + 0.5, [used]) : preferred;
        used.add(position);
        return position;
    }

    function crossTrack(preferred, start, end, gaps) {
        const lane = Math.round(preferred / PORT_STEP);
        for (let offset = 0; offset <= (end - start) / PORT_STEP + 1; offset++) {
            for (const index of offset ? [lane - offset, lane + offset] : [lane]) {
                const position = index * PORT_STEP;
                if (position < start || position > end || gaps.some(gap => gap.has(position))) continue;
                if (gaps.some(gap => [...gap].some(other => Math.abs(other - position) < PORT_STEP))) continue;
                for (const gap of gaps) gap.add(position);
                return position;
            }
        }
        const position = widestTrack(preferred, start, end, gaps);
        for (const gap of gaps) gap.add(position);
        return position;
    }

    function route(container) {
        const {right, rows, gaps, crossStart, mainStart, boundaryStep} = container.plan;
        const origin = right ? [container.y, container.x] : [container.x, container.y];
        const point = (cross, main) => right ?
            {x: origin[1] + main, y: origin[0] + cross} : {x: origin[0] + cross, y: origin[1] + main};
        const coordinates = position => right ?
            [position.y - origin[0], position.x - origin[1]] : [position.x - origin[0], position.y - origin[1]];
        const breadth = right ? container.height : container.width;
        const length = right ? container.width : container.height;
        const usedCross = new Set();
        const usedMain = new Set();
        const farSide = new Set();
        const exterior = [];

        for (const slot of container.ports) {
            const [cross, main] = coordinates(slot.point);
            if (Math.abs(cross - breadth) < 0.000001) farSide.add(main);
        }
        for (const [index, branch] of container.branches.entries()) {
            const mainPosition = length * (index + 1) / (container.branches.length + 1);
            const boundary = branch.outer?.point ??
                point(breadth, crossTrack(mainPosition, 8, length - 8, [farSide]));
            const [cross, main] = coordinates(boundary);
            const side = cross < 0.000001 ? -1 : (cross > breadth - 0.000001 ? 1 : 0);
            if (side) usedMain.add(main);
            else usedCross.add(cross);
            exterior.push({branch, boundary, cross, main, side});
        }

        const gapPositions = new Map();
        for (const track of gaps.flat()) {
            if (!gapPositions.has(track.main)) gapPositions.set(track.main, boundaryTrack(track.main, usedMain));
            track.main = gapPositions.get(track.main);
        }
        for (const item of rows.flat()) {
            const box = item.box;
            if (!box) continue;
            const depth = right ? box.width : box.height;
            for (const slot of box.ports) {
                slot.point = point(slot.cross, item.main + (slot.far ? depth : 0));
            }
        }

        for (const join of container.joins) {
            const low = join.departure;
            const high = join.arrival;
            let cross = low.cross;
            const points = [low.point];
            for (const track of join.tracks) {
                points.push(point(cross, track.main));
                cross = track.cross;
                points.push(point(cross, track.main));
            }
            points.push(high.point);
            join.points = join.forward ? points : points.reverse();
        }

        for (const [index, entry] of exterior.entries()) {
            const {branch, boundary, cross, main, side} = entry;
            const gutter = boundaryTrack(side < 0 ? crossStart + 8 + index * boundaryStep :
                breadth - 26 - index * boundaryStep, usedCross);
            const track = branch.track.main;
            const points = [branch.inner.point, point(branch.inner.cross, track), point(gutter, track)];
            if (side) points.push(point(gutter, main));
            else {
                const perimeter = boundaryTrack(
                    main < length / 2 ? mainStart + 8 + index * boundaryStep :
                        length - 26 - index * boundaryStep, usedMain);
                points.push(point(gutter, perimeter), point(cross, perimeter));
            }
            points.push(boundary);
            branch.points = points;
        }

        for (const child of container.children) {
            child.x = container.x + child.local.x;
            child.y = container.y + child.local.y;
            if (child.children) route(child);
        }
    }

    function finishEdge(edge) {
        const from = edge.arms[0].slice().reverse().flatMap(branch => branch.points);
        const to = edge.arms[1].flatMap(branch => [...branch.points].reverse());
        const points = [...from, ...(edge.join?.points ?? []), ...to].filter((point, index, all) =>
            index === 0 || point.x !== all[index - 1].x || point.y !== all[index - 1].y);
        return {...edge.record, from: edge.from.id, to: edge.to.id, points};
    }

    function layout(model, measure, config = {}) {
        const overlay = model.overlay ?? {};
        const show = config.show ?? {};
        const {root, boxes} = buildTree(model.facts?.elements ?? {}, overlay, show);
        const edges = buildEdges(model, boxes);
        const ordered = [];

        function size(box, landscape) {
            if (box !== root) ordered.push(box);
            if (!box.children) {
                sizeClassifier(box, measure, show);
                return 1;
            }
            box.classCount = box.children.reduce((sum, child) => sum +
                size(child, landscape && box.children.length === 1), 0);
            const directions = overlay.layout?.packages ?? {};
            const direction = (box !== root && Object.hasOwn(directions, box.id) ? directions[box.id]?.direction : null)
                ?? overlay.layout?.direction;
            arrange(box, measure, direction === "right", landscape && direction !== "right");
            return box.classCount;
        }

        size(root, true);
        root.x = 0;
        root.y = 0;
        route(root);
        return {
            boxes: ordered.map(({id, kind, name, parent, role, x, y, width, height,
                title, stereotype, abstract, counts, compartments, headerHeight, compartmentHeights,
                tabWidth, classCount}) => ({
                id, kind, name, parent: parent.id, role, x, y, width, height, title, stereotype, abstract,
                counts, compartments, headerHeight, compartmentHeights, tabWidth, classCount
            })),
            edges: edges.detail.map(finishEdge),
            packageEdges: edges.overview,
            packageImports: edges.imports,
            bounds: {x: 0, y: 0, width: root.width, height: root.height}
        };
    }

    layout.shorten = shorten;
    layout.tabHeight = TAB_HEIGHT;
    layout.memberStep = MEMBER_STEP;
    if (typeof module === "object" && module.exports) module.exports = layout;
    else window.PlatLayout = layout;
})();
