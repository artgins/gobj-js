/***********************************************************************
 *          package_entries.test.js
 *
 *      The files that package.json gives to a consumer are files of the
 *      build, and node reads each one in its format: in a package of
 *      "type": "module" a `.js` is an ES module, so the CommonJS bundle
 *      is a `.cjs`. It was `gobj-js.cjs.js`, and a require() of the
 *      package threw "exports is not defined in ES module scope".
 *
 *          Copyright (c) 2026, ArtGins.
 *          All Rights Reserved.
 ***********************************************************************/
import {describe, test, expect} from "vitest";
import {readFileSync} from "node:fs";
import config from "../vite.config.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const outputs = config.build.rollupOptions.output;

/*  The format of the build that writes `file`, a path of package.json  */
function format_of(file)
{
    const output = outputs.find((o) => `dist/${o.entryFileNames}` === file.replace(/^\.\//, ""));
    return output ? output.format : null;
}

describe("the entries of the package", () => {

    test("import and require have a bundle of their format", () => {
        expect(format_of(pkg.exports.import)).toBe("es");
        expect(format_of(pkg.module)).toBe("es");
        expect(format_of(pkg.exports.require)).toBe("cjs");
        expect(format_of(pkg.main)).toBe("cjs");
    });

    test("node reads each one as what it is", () => {
        expect(pkg.type).toBe("module");
        for(const output of outputs) {
            expect(`${output.format} ${output.entryFileNames.endsWith(".cjs")}`)
                .toBe(`${output.format} ${output.format === "cjs"}`);
        }
    });
});
