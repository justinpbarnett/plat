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
    const DRAWIO = {
        project: "draw.io",
        file: "src/main/webapp/js/grapheditor/Shapes.js",
        license: "Apache-2.0",
        url: "https://github.com/jgraph/drawio"
    };
    const SOURCES = {
        open: {...MERMAID, file: MERMAID.file.replace(/\.ts$/, ".js"), symbol: "openArrow"},
        triangle: {...MERMAID, symbol: "extension"},
        filledDiamond: {...MERMAID, symbol: "composition"},
        hollowDiamond: {...MERMAID, symbol: "aggregation"},
        packageTab: {...NOMNOML, symbol: "package"},
        component: {
            ...DRAWIO,
            symbol: "ModuleShape.redrawPath (shape=module), v28.2.5",
            sourceUrl: "https://github.com/jgraph/drawio/blob/eaae294cba5010e3a9d04b685407e79512f88d2d/src/main/webapp/js/grapheditor/Shapes.js#L2963-L3015",
            normalization: "Evaluate at w=32, h=50 with defaults jettyWidth=20, jettyHeight=10; map x to x/2 and y to 2*y/5, then encode the background and foreground commands as SVG paths in the 16 × 20 viewBox."
        }
    };

    const component = {
        viewBox: "0 0 16 20",
        background: "M5 0H16V20H5V16H0V12H5V8H0V4H5Z",
        foreground: "M5 4H10V8H5 M5 12H10V16H5"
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

    window.PlatSymbols = {SOURCES, markers, ends, packageTab, component};
})();
