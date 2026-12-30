import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

// Load the inline application functions, stopping before browser event registration.
for (const file of ["index.html", "space-control-generator.html"]) {
  const html = await readFile(new URL(file, import.meta.url), "utf8");
  const script = html.match(/<script>([\s\S]+?)<\/script>/)[1];
  const startUi = script.indexOf('    document.querySelector(".topbar .toolbar")');
  assert.ok(startUi > 0);
  const app = new vm.Script(script.slice(0, startUi) + "\nthis.data = state;", { filename: file });
  const row = { so: "CUL", co: "NSL", pod: "AEJEA", qty20: 4, qty40: 2, empty20: 1, empty40: 0, weight: 85.5 };

  function setup(mode, codes = ["CUL"]) {
    const ctx = { structuredClone };
    app.runInNewContext(ctx);
    const carriers = codes.map(code => ctx.defaultCarrier(code));
    ctx.readCarrierRows = () => carriers;
    const preview = { mode, sheetName: "WB", carriers, maintainedCarriers: carriers,
      pods: [{ port: row.pod }], issues: [], results: [] };
    function add(port, rows, special = []) {
      const choice = { port, vvd: "TEST2701W", sheetName: "WB", polIndex: preview.results.length };
      ctx.recordTdrBatchLine(preview, choice, { ok: true, result: { rows, special } });
      assert.equal(preview.results.at(-1).status, "ok");
      return ctx.issueByKey(`co:WB:${choice.polIndex}:NSL`, preview);
    }
    return { ctx, preview, add };
  }

  test(file + " · Quick TDR keeps CO decisions local to the POL and reversible", () => {
    const { ctx, preview, add } = setup("quick-bound");
    const busan = add("KRPUS", [row, { ...row, so: "NSL" }]);
    const shanghai = add("CNSHA", [row]);
    assert.ok(busan.options.some(o => o.value === "AS_SO" && o.label.includes("NSL")));
    busan.value = "AS_SO";
    shanghai.value = "SOC";
    // A real SO NSL can still have its own decision.
    ctx.issueByKey("so:NSL", preview).value = "CUL";
    const blocks = ctx.buildQuickTdrBlocks(preview);
    assert.deepEqual(Array.from(blocks, b => b.carrier), ["CUL", "NSL", "TOTAL"]);
    const totals = block => Array.from(block.sections, s => s.rowTotals.at(-1).teus);
    assert.deepEqual(totals(blocks[0]), [9, 9, 18]);
    assert.deepEqual(totals(blocks[1]), [9, 0, 9]);
    assert.deepEqual(totals(blocks[2]), [18, 9, 27]);
    busan.value = "LILIAN";
    const reset = ctx.buildQuickTdrBlocks(preview);
    assert.deepEqual(Array.from(reset, b => b.carrier), ["CUL"]);
    assert.deepEqual(totals(reset[0]), [18, 9, 27]);
  });

  test(file + " · partner entries, special cargo, MT, weight and audit follow the CO", () => {
    const { ctx, preview, add } = setup("bound");
    add("KRPUS", [row], [{ ...row, tk20: 1, dg40: 1, rf20: 1 }]).value = "AS_SO";
    const carriers = ctx.resolvedTdrCarriers(preview);
    assert.deepEqual(Array.from(carriers, c => c.code), ["CUL", "NSL"]);
    const { polEntries, polAudit } = ctx.buildTdrPolPayload(preview, preview.results[0], carriers, preview.pods);
    assert.deepEqual(Object.keys(polEntries), ["WB_NSL"]);
    const matrix = ctx.tdrManualValueMatrix(polEntries.WB_NSL, 1, preview.pods);
    const block = ctx.buildTdrManualBlock(matrix, preview.pods);
    assert.deepEqual(Array.from(block.rowTotals, r => r.teus), [4, 0, 0, 0, 1, 2, 1, 1, 0, 9]);
    assert.equal(block.rowTotals.at(-2).left, 85.5);
    assert.match(polAudit.WB_TOTAL["1|MT|0|left"][0], /^NSL - .*SO CUL \/ CO NSL/);
    assert.equal(row.so, "CUL");
  });

  test(file + " · existing partner stays unique and skipped POD stays T/S", () => {
    const { ctx, preview, add } = setup("single", ["CUL", "NSL"]);
    preview.carriers[1].wbTeus = 320;
    add("KRPUS", [row, { ...row, pod: "AEKLF" }]).value = "AS_SO";
    ctx.issueByKey("pod:AEKLF", preview).value = "AEJEA";
    const carriers = ctx.resolvedTdrCarriers(preview);
    assert.equal(carriers.length, 2);
    assert.equal(carriers[1].wbTeus, 320);
    const result = preview.results[0];
    const ts = ctx.tdrClassification(preview, result.choice, result.rows[1]);
    assert.equal(ts.carrier, "NSL");
    assert.equal(ts.category, "T/S");
    assert.equal(ts.targetPod, "AEJEA");
  });
}
