(() => {
    "use strict";

    const MERMAID = {
        project: "Mermaid",
        file: "packages/mermaid/src/rendering-util/rendering-elements/markers.ts",
        license: "MIT",
        url: "https://github.com/mermaid-js/mermaid"
    };
    const NOMNOML = {
        project: "nomnoml",
        file: "src/visuals.ts",
        license: "MIT",
        url: "https://github.com/skanaar/nomnoml"
    };
    const SOURCES = {
        open: {...MERMAID, file: MERMAID.file.replace(/\.ts$/, ".js"), symbol: "openArrow"},
        triangle: {...MERMAID, symbol: "extension"},
        filledDiamond: {...MERMAID, symbol: "composition"},
        hollowDiamond: {...MERMAID, symbol: "aggregation"},
        packageTab: {...NOMNOML, symbol: "package"}
    };

    const diamond = "M 18,7 L9,13 L1,7 L9,1 Z";
    const markers = {
        open: {
            path: "M 1 1 L 11 6 L 1 11", reference: [11, 6], viewBox: "0 0 12 12",
            width: 12, height: 12, style: "marker-open"
        },
        triangle: {
            path: "M 1,1 V 13 L18,7 Z", reference: [18, 7], viewBox: "0 0 20 14",
            width: 20, height: 14, style: "marker-hollow"
        },
        filledDiamond: {
            path: diamond, reference: [1, 7], viewBox: "0 0 20 14",
            width: 20, height: 14, style: "marker-solid"
        },
        hollowDiamond: {
            path: diamond, reference: [1, 7], viewBox: "0 0 20 14",
            width: 20, height: 14, style: "marker-hollow"
        }
    };
    const openEnd = {name: "open", side: "end"};
    const triangleEnd = {name: "triangle", side: "end"};
    const ends = {
        generalization: triangleEnd,
        realization: triangleEnd,
        composition: {name: "filledDiamond", side: "start"},
        aggregation: {name: "hollowDiamond", side: "start"},
        association: openEnd,
        dependency: openEnd
    };

    function packageTab(width, height) {
        return "M 0 " + height + " V 0 H " + width + " V " + height + " Z";
    }

    window.PlatSymbols = {SOURCES, markers, ends, packageTab};
})();
