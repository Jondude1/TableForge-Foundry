/**
 * Headless smoke tests for TableForge's pure logic libraries.
 * Run: node tests/smoke.mjs
 *
 * The module's lib files use `.js` ESM specifiers (Foundry convention), so
 * this harness copies them to a temp dir as `.mjs` with specifiers rewritten,
 * then imports and exercises them. No Foundry globals are needed: everything
 * under scripts/lib/ is Foundry-free by design.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const libDir = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "lib");
const tmp = mkdtempSync(join(tmpdir(), "tf-smoke-"));
for (const f of ["dice.js", "wordtables.js", "terrains.js", "ai.js", "generators.js", "maps.js", "store.js", "foundry.js"]) {
  const src = readFileSync(join(libDir, f), "utf8").replace(/(from\s+["']\.\/)([a-z]+)(\.js)(["'])/g, "$1$2.mjs$4");
  writeFileSync(join(tmp, f.replace(/\.js$/, ".mjs")), src);
}
const imp = (n) => import(pathToFileURL(join(tmp, n)).href);

let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; }
  else { failed++; console.error(`  FAIL: ${name}`); }
}
function section(name) { console.log(`\n== ${name}`); }

const dice = await imp("dice.mjs");
const G = await imp("generators.mjs");
const S = await imp("store.mjs");
const M = await imp("maps.mjs");
const T = await imp("terrains.mjs");
const AI = await imp("ai.mjs");
const F = await imp("foundry.mjs");

// ---------- dice & table math ----------
section("dice / table math");
for (const sides of dice.DICE) {
  let ok = true;
  for (let i = 0; i < 500; i++) { const r = dice.rollDie(sides); if (r < 1 || r > sides) ok = false; }
  check(`rollDie d${sides} in range`, ok);
}
for (const [sides, count] of [[100, 20], [20, 20], [6, 4], [12, 12], [4, 1]]) {
  const rs = dice.ranges(sides, count);
  const covered = new Set();
  let contiguous = rs.length === count && rs[0][0] === 1 && rs[rs.length - 1][1] === sides;
  for (const [lo, hi] of rs) for (let n = lo; n <= hi; n++) { if (covered.has(n)) contiguous = false; covered.add(n); }
  check(`ranges(${sides}, ${count}) contiguous over 1..${sides}`, contiguous && covered.size === sides);
}
check("d100 label shows 100 as 00", dice.rangeLabel(96, 100, 100) === "96–00");
check("defaultCount d100 = 20", dice.defaultCount(100) === 20);
check("defaultCount d6 = 6", dice.defaultCount(6) === 6);
const ef = dice.entriesFor(6, ["a", "b"]);
check("entriesFor splits text with ranges", ef.length === 2 && ef[0].minRoll === 1 && ef[1].maxRoll === 6);

// ---------- forge: offline cards for all types ----------
section("forge offline generators");
check("six generatable types", G.GENERATABLE.length === 6);
for (const type of G.GENERATABLE) {
  const cards = G.offlineCards(type, 4);
  check(`${type}: 4 well-formed cards`, cards.length === 4 && cards.every(
    (c) => typeof c.title === "string" && c.title.length > 0 &&
           typeof c.body === "string" && c.body.length > 0 &&
           typeof c.tags === "string" && typeof c.key === "string" && c.pinned === false));
}
const flesh = G.offlineFleshOut("NPC", "Maren Copperkettle", "Runs the ferry.", 2);
check("flesh-out keeps the given name", flesh.length === 2 && flesh.every((c) => c.title === "Maren Copperkettle" && c.body.includes("Runs the ferry.")));
const genEntries = G.offlineTableEntries("Tavern rumors", 10);
check("offline table entries: 10 non-empty strings", genEntries.length === 10 && genEntries.every((e) => typeof e === "string" && e.length > 0));
check("cardsToEntries maps cards to phrases", G.cardsToEntries([{ title: "A thing", body: "B" }], 3).length === 1);

// ---------- ai layer parsing ----------
section("ai layer");
check("parseObject: plain JSON", AI.parseObject('{"a":1}')?.a === 1);
check("parseObject: fenced JSON", AI.parseObject("```json\n{\"a\":2}\n```")?.a === 2);
let junkThrew = false;
try { AI.parseObject("not json at all"); } catch (e) { junkThrew = e instanceof AI.AiError; }
check("parseObject: junk → throws AiError (callers fall back to offline)", junkThrew);
check("aiReady: empty settings → false", AI.aiReady({}) === false);
check("aiReady: key → true", AI.aiReady({ anthropicKey: "sk-test" }) === true);
check("aiReady: ollama → true", AI.aiReady({ ollamaUrl: "http://localhost:11434" }) === true);

// ---------- tables (store) ----------
section("tables");
const t100 = S.buildTable({ name: "Omens", sides: 100, texts: Array.from({ length: 20 }, (_, i) => `Omen ${i + 1}`) });
check("d100 table: last entry ends at 100", t100.entries.length === 20 && t100.entries[19].maxRoll === 100);
let rollsOk = true;
for (let i = 0; i < 300; i++) {
  const { roll, entry } = S.rollOnTable(t100);
  if (roll < 1 || roll > 100 || !entry || roll < entry.minRoll || roll > entry.maxRoll) rollsOk = false;
}
check("rollOnTable: 300 rolls all land in their entry's range", rollsOk);
const t6 = S.setTableTexts(S.buildTable({ name: "Small", sides: 6, texts: [] }), ["a", "b", "c"]);
check("setTableTexts re-splits ranges over 1..6", t6.entries.length === 3 && t6.entries[0].minRoll === 1 && t6.entries[2].maxRoll === 6);
let log = [];
for (let i = 0; i < 105; i++) log = S.pushRollLog(log, { table: "T", sides: 6, roll: 1, text: "", at: i });
check("roll log caps at 100, newest first", log.length === 100 && log[0].at === 104);

// ---------- story beats ----------
section("story beats");
let beats = [];
beats = S.addBeat(beats, { title: "Opening", act: "Act I", summary: "s" });
beats = S.addBeat(beats, { title: "Complication", act: "Act I", summary: "" });
beats = S.addBeat(beats, { title: "Climax", act: "Act II", summary: "" });
check("beats append in order", beats.map((b) => b.title).join(",") === "Opening,Complication,Climax");
const groups = S.groupBeatsByAct(beats);
check("beats group by act in order", groups.length === 2 && groups[0].act === "Act I" && groups[0].beats.length === 2);
beats = S.setBeatStatus(beats, beats[0].id, "DONE");
check("beat status set", beats[0].status === "DONE" && G.BEAT_STATUS[beats[0].status] === "Done" && S.BEAT_STATUSES.includes("DONE"));
const ins = S.insertBeat(beats, 0, { title: "Bridge", act: "Act I" });
check("fill-gap insert lands after index 0", ins.beats.indexOf(ins.beat) === 1 && ins.beats.length === 4 && ins.beats[1].title === "Bridge");
beats = S.moveBeat(ins.beats, ins.beats[3].id, -1);
check("moveBeat reorders", beats[2].title === "Climax");
const beatFromCard = S.cardToBeat({ title: "Card beat", body: "body text", tags: [] }, "Act II");
check("cardToBeat shape", beatFromCard.title === "Card beat" && beatFromCard.summary === "body text" && beatFromCard.status === "PLANNED");

// ---------- ideas ----------
section("ideas");
let ideas = [];
({ ideas } = S.addIdea(ideas, { type: "NPC", title: "Ferryman", body: "Rows at night.", tags: "river, night" }));
({ ideas } = S.addIdea(ideas, { type: "MAGIC_ITEM", title: "Lantern", body: "Glows near lies.", tags: [] }));
({ ideas } = S.addIdea(ideas, { type: "NOTE", title: "Loose thread", body: "The bell tolls twice.", tags: [], isOwn: true }));
check("ideas added with ids", ideas.length === 3 && ideas.every((i) => i.id));
const ferryman = ideas.find((i) => i.title === "Ferryman");
const lantern = ideas.find((i) => i.title === "Lantern");
check("idea tags kept as the bank's string", ferryman.tags === "river, night");
check("filter by search", S.filterIdeas(ideas, { search: "ferry" }).length === 1);
check("filter by type", S.filterIdeas(ideas, { type: "MAGIC_ITEM" }).length === 1);
ideas = S.updateIdea(ideas, lantern.id, { favorite: true });
check("filter favorites", S.filterIdeas(ideas, { favoritesOnly: true }).length === 1);
check("filter unused", S.filterIdeas(ideas, { unusedOnly: true }).length === 3);
const ib = S.ideaToBeat(ferryman);
check("ideaToBeat shape", ib.title === "Ferryman" && ib.summary.includes("Rows at night."));
const inode = S.ideaToNode(ferryman, 10, 20);
check("ideaToNode shape", inode.label === "Ferryman" && inode.kind === "npc" && inode.x === 10 && inode.ideaId === ferryman.id);

// ---------- concepts graph ----------
section("concepts");
let graph = { nodes: [], edges: [] };
let nodeA, nodeB;
({ graph, node: nodeA } = S.addNode(graph, { label: "The Abbey", kind: "faction", x: 100, y: 80 }));
({ graph, node: nodeB } = S.addNode(graph, { label: "Brother Anselm", kind: "person", x: 300, y: 200 }));
const edgeRes = S.addEdge(graph, { from: nodeA.id, to: nodeB.id, label: "secretly funds" });
graph = edgeRes.graph;
check("edge added with label", graph.edges.length === 1 && graph.edges[0].label === "secretly funds");
check("self-link refused", S.addEdge(graph, { from: nodeA.id, to: nodeA.id, label: "x" }).edge === null);
graph = S.moveNode(graph, nodeA.id, 150, 90);
check("node moved", graph.nodes.find((n) => n.id === nodeA.id).x === 150);
const roundTripped = JSON.parse(JSON.stringify(graph));
check("graph JSON round-trip", roundTripped.nodes.length === 2 && roundTripped.edges[0].from === nodeA.id);
graph = S.removeNode(graph, nodeA.id);
check("removeNode cascades edges", graph.nodes.length === 1 && graph.edges.length === 0);

// ---------- maps ----------
section("maps");
const map = M.newMap("Test", 8, 6, "g", 5);
check("blank map terrain fills grid", map.terrain.length === 48 && map.terrain.split("").every((c) => c === "g"));
const painted = M.paint(map, [{ terrain: T.terrainFromKey("water"), cells: M.rectCells(map, { x: 0, y: 0, w: 2, h: 2 }) }]);
check("paint applies to rect cells", painted[0] === "w" && painted[1] === "w" && painted[8] === "w" && painted[2] === "g");
const sel = { x: 1, y: 1, w: 2, h: 2 };
const waterEdit = M.offlineMapEdit(map, sel, "make this water");
check("offline edit: 'make this water' paints selection", waterEdit.terrain.length === 1 && waterEdit.terrain[0].cells.length === 4 && waterEdit.terrain[0].terrain.key === "water");
const lightEdit = M.offlineMapEdit(map, { x: 0, y: 0, w: 1, h: 1 }, "a lighthouse that takes up 4 squares");
check("offline edit: 'takes up 4 squares' → 2x2 feature", lightEdit.features.length === 1 && lightEdit.features[0].w === 2 && lightEdit.features[0].h === 2 && /lighthouse/i.test(lightEdit.features[0].name));
const hutEdit = M.offlineMapEdit(map, { x: 0, y: 0, w: 1, h: 1 }, "add a 3x2 hut");
check("offline edit: '3x2' parsed", hutEdit.features.length === 1 && hutEdit.features[0].w === 3 && hutEdit.features[0].h === 2);
const applied = M.applyMapEdit(map, lightEdit);
check("applyMapEdit adds feature with id", applied.features.length === 1 && typeof applied.features[0].id === "string");
const parsed = M.parseMapEdit('{"summary":"s","paints":[],"features":[{"name":"Keep","x":0,"y":0,"w":99,"h":1}]}', map);
check("parseMapEdit clamps feature size to grid", parsed.features[0].w === 8);
const scene = M.mapToSceneData(map, "tableforge-maps/Test.png");
check("scene payload: pixel size = cells × 100", scene.width === 800 && scene.height === 600 && scene.grid.size === 100);
check("scene payload: GM-only + background set", scene.ownership.default === 0 && scene.img === "tableforge-maps/Test.png");
check("map journal html includes name", M.mapJournalHtml(map).includes("Test"));
check("renderMapDataUrl returns null headless (no document)", M.renderMapDataUrl(map) === null);

// ---------- loot ----------
section("loot");
const lootItems = [1, 2, 3, 4].map((n) => ({
  id: `i${n}`, actorId: "a1", name: `Item ${n}`, type: "equipment",
  rarity: "rare", requiresAttunement: true, attuned: false, charges: null, img: "",
}));
check("attune 1st ok", S.setAttuned(lootItems, "i1", true).ok === true);
lootItems[0].attuned = true;
S.setAttuned(lootItems, "i2", true); lootItems[1].attuned = true;
S.setAttuned(lootItems, "i3", true); lootItems[2].attuned = true;
check("countAttuned = 3", S.countAttuned(lootItems, "a1") === 3);
check("4th attunement blocked with reason", S.setAttuned(lootItems, "i4", true).ok === false);
check("un-attune always ok", S.setAttuned(lootItems, "i1", false).ok === true);
const grouped = S.groupLootByHolder([{ ...lootItems[0] }, { ...lootItems[1], actorId: "a2" }]);
check("groupLootByHolder splits by actor", grouped.get("a1").length === 1 && grouped.get("a2").length === 1);

// ---------- manual forge cards ----------
section("manual forge cards");
const npcTemplate = G.manualCardTemplate("NPC");
check("NPC template scaffolds the card's labeled lines", npcTemplate.includes("Role:") && npcTemplate.includes("Secret:") && npcTemplate.includes("Hook:"));
const itemTemplate = G.manualCardTemplate("MAGIC_ITEM");
check("MAGIC_ITEM template scaffolds rarity/attunement lines", itemTemplate.includes("Rarity:") && itemTemplate.includes("Attunement:") && itemTemplate.includes("Properties:"));
const myNpc = G.manualCard("NPC", { title: "Maren Copperkettle", body: "Role: ferryman\nSecret: rows for the Abbey", tags: "river, night" });
check("manual NPC card: generated card shape", typeof myNpc.key === "string" && myNpc.title === "Maren Copperkettle" && myNpc.body.includes("ferryman") && myNpc.tags === "river, night" && myNpc.pinned === false);
check("manual NPC card: marked as the user's own", myNpc.isOwn === true && myNpc.source === "manual" && myNpc.type === "NPC");
const myItem = G.manualCard("MAGIC_ITEM", { title: "Sunspike Dagger", body: "Rarity: Rare\nProperties: +1, glows near undead", tags: "loot" });
check("manual MAGIC_ITEM card: shape + own marker", myItem.type === "MAGIC_ITEM" && myItem.isOwn === true && myItem.body.includes("Rarity: Rare"));
const untitled = G.manualCard("EVENT", {});
check("manual card with no title gets a type default", untitled.title === "Untitled event" && untitled.isOwn === true);

// ---------- card edit round-trip ----------
section("card edit");
const genCard = { ...G.offlineCards("NPC", 1)[0], savedName: "Old Journal" };
let board = [myNpc, genCard];
board = G.updateCard(board, myNpc.key, { title: "Maren the Ferryman", body: "Role: ferryman, retired", tags: "river" });
const edited = board.find((c) => c.key === myNpc.key);
check("edit changes title/body/tags", edited.title === "Maren the Ferryman" && edited.body === "Role: ferryman, retired" && edited.tags === "river");
check("edit preserves key, pin and source markers", edited.key === myNpc.key && edited.pinned === false && edited.isOwn === true && edited.source === "manual");
check("edit leaves other cards untouched", board.find((c) => c.key === genCard.key).title === genCard.title);
board = G.updateCard(board, genCard.key, { title: "Renamed Generated" });
const editedGen = board.find((c) => c.key === genCard.key);
check("editing a saved card clears savedName (world doc no longer matches)", editedGen.title === "Renamed Generated" && editedGen.savedName === undefined);
check("editing a generated card does not re-mark it as own", editedGen.isOwn === undefined);

// ---------- ideas bank edit (saved Forge items) ----------
section("ideas bank edit");
let bank = [];
({ ideas: bank } = S.addIdea(bank, { type: myItem.type, title: myItem.title, body: myItem.body, tags: myItem.tags, isOwn: Boolean(myItem.isOwn) }));
const banked = bank[0];
check("manual card banks with isOwn carried over", banked.isOwn === true && banked.type === "MAGIC_ITEM");
bank = S.updateIdea(bank, banked.id, { title: "Sunspike Dagger (revised)", body: "Rarity: Very rare", tags: "loot, revised" });
check("bank edit round-trip: fields updated", bank[0].title === "Sunspike Dagger (revised)" && bank[0].body === "Rarity: Very rare" && bank[0].tags === "loot, revised");
check("bank edit preserves id and own marker", bank[0].id === banked.id && bank[0].isOwn === true);

// ---------- manual loot item ----------
section("manual loot item");
const lootData = F.manualItemData(
  { name: "Sunspike Dagger", body: "Glows near undead.", rarity: "Rare", charges: "3", requiresAttunement: true },
  "equipment",
);
check("manual loot: name + type via pickItemType path value", lootData.name === "Sunspike Dagger" && lootData.type === "equipment");
check("manual loot: GM-only ownership default 0", lootData.ownership?.default === 0);
check("manual loot: flags shape matches ideaToLoot (body/tags/source)", lootData.flags.tableforge.body === "Glows near undead." && lootData.flags.tableforge.tags === "" && typeof lootData.flags.tableforge.source === "string");
check("manual loot: marked manual, rarity/charges/attunement in flags", lootData.flags.tableforge.source === "manual" && lootData.flags.tableforge.rarity === "Rare" && lootData.flags.tableforge.charges === "3" && lootData.flags.tableforge.requiresAttunement === true && lootData.flags.tableforge.attuned === false);
check("manual loot: blank name defaults", F.manualItemData({}, "loot").name === "Unnamed item");

// ---------- beat edit round-trip ----------
section("beat edit");
let eBeats = [];
eBeats = S.addBeat(eBeats, { title: "Opening", act: "Act I", summary: "First summary" });
eBeats = S.addBeat(eBeats, { title: "Complication", act: "Act I", summary: "" });
eBeats = S.setBeatStatus(eBeats, eBeats[0].id, "IN_PLAY");
const eBeatId = eBeats[0].id;
const eBeatsBefore = JSON.stringify(eBeats);
eBeats = S.updateBeat(eBeats, eBeatId, { title: "Cold Open", act: "Prologue", summary: "Revised summary" });
check("beat edit: title/act/summary updated in place", eBeats[0].title === "Cold Open" && eBeats[0].act === "Prologue" && eBeats[0].summary === "Revised summary");
check("beat edit: id, status and order preserved", eBeats[0].id === eBeatId && eBeats[0].status === "IN_PLAY" && eBeats.length === 2 && eBeats[1].title === "Complication");
check("beat edit: other beats untouched, input array not mutated", eBeats[1].summary === "" && JSON.parse(eBeatsBefore)[0].title === "Opening");
const regrouped = S.groupBeatsByAct(eBeats);
check("beat edit: regroups under the new act", regrouped[0].act === "Prologue" && regrouped[0].beats[0].id === eBeatId);
check("beat edit: partial patch keeps other fields", S.updateBeat(eBeats, eBeatId, { summary: "Only summary" })[0].title === "Cold Open");

// ---------- concept edge label edit round-trip ----------
section("edge label edit");
let eGraph = { nodes: [], edges: [] };
let eNodeA, eNodeB;
({ graph: eGraph, node: eNodeA } = S.addNode(eGraph, { label: "The Abbey", kind: "faction", x: 10, y: 10 }));
({ graph: eGraph, node: eNodeB } = S.addNode(eGraph, { label: "Brother Anselm", kind: "person", x: 200, y: 120 }));
({ graph: eGraph } = S.addEdge(eGraph, { from: eNodeA.id, to: eNodeB.id, label: "funds" }));
const eEdgeId = eGraph.edges[0].id;
eGraph = S.updateEdge(eGraph, eEdgeId, { label: "secretly funds" });
check("edge edit: label updated", eGraph.edges[0].label === "secretly funds");
check("edge edit: id and endpoints preserved", eGraph.edges[0].id === eEdgeId && eGraph.edges[0].from === eNodeA.id && eGraph.edges[0].to === eNodeB.id);
check("edge edit: nodes untouched", eGraph.nodes.length === 2 && eGraph.nodes[0].label === "The Abbey");
check("edge edit: label can be cleared, graph JSON round-trips", S.updateEdge(eGraph, eEdgeId, { label: "" }).edges[0].label === "" && JSON.parse(JSON.stringify(eGraph)).edges[0].label === "secretly funds");

// ---------- map feature edit round-trip ----------
section("map feature edit");
const fMap = M.applyMapEdit(M.newMap("Feature Test", 8, 6, "g", 5),
  M.offlineMapEdit(M.newMap("Feature Test", 8, 6, "g", 5), { x: 0, y: 0, w: 1, h: 1 }, "a lighthouse that takes up 4 squares"));
const fOrig = fMap.features[0];
const fEdited = M.updateFeature(fMap, fOrig.id, { name: "The Gull Lighthouse", description: "Read-aloud: A white tower over the rocks.\nSecret: the keeper is a ghost." });
const fNew = fEdited.features[0];
check("feature edit: name and description updated", fNew.name === "The Gull Lighthouse" && fNew.description.includes("keeper is a ghost"));
check("feature edit: id, position and size preserved", fNew.id === fOrig.id && fNew.x === fOrig.x && fNew.y === fOrig.y && fNew.w === 2 && fNew.h === 2);
check("feature edit: input map not mutated, count unchanged", fMap.features[0].name === fOrig.name && fEdited.features.length === 1);
check("feature edit: journal html carries the new name/description", M.mapJournalHtml(fEdited).includes("The Gull Lighthouse") && M.mapJournalHtml(fEdited).includes("keeper is a ghost"));
check("feature edit: blank name keeps the existing one", M.updateFeature(fEdited, fOrig.id, { name: "  " }).features[0].name === "The Gull Lighthouse");
check("feature edit: description can be cleared", M.updateFeature(fEdited, fOrig.id, { description: "" }).features[0].description === "");

// ---------- table name/die/description edit round-trip ----------
section("table edit");
const tblOrig = S.buildTable({ name: "Omens", sides: 20, description: "Portents", texts: ["A", "B", "C", "D"] });
const tblRenamed = S.updateTable(tblOrig, { name: "Dark Omens", description: "Portents & dreams" });
check("table edit: name/description updated", tblRenamed.name === "Dark Omens" && tblRenamed.description === "Portents & dreams");
check("table edit: id, die and entries untouched when die unchanged", tblRenamed.id === tblOrig.id && tblRenamed.sides === 20 && JSON.stringify(tblRenamed.entries) === JSON.stringify(tblOrig.entries));
check("table edit: input table not mutated", tblOrig.name === "Omens" && tblOrig.description === "Portents");
const tblUp = S.updateTable(tblOrig, { sides: 100 });
const upCovered = new Set();
for (const e of tblUp.entries) for (let n = e.minRoll; n <= e.maxRoll; n++) upCovered.add(n);
check("table edit: bigger die re-splits ranges contiguously over 1..100, texts kept", tblUp.sides === 100 && tblUp.entries.length === 4 && tblUp.entries.map((e) => e.text).join(",") === "A,B,C,D" && upCovered.size === 100 && tblUp.entries[3].maxRoll === 100);
let upRollsOk = true;
for (let i = 0; i < 200; i++) { const { roll, entry } = S.rollOnTable(tblUp); if (!entry || roll < entry.minRoll || roll > entry.maxRoll) upRollsOk = false; }
check("table edit: rolls still land in their entry after a die change", upRollsOk);
const tblBig = S.buildTable({ name: "Big", sides: 100, texts: Array.from({ length: 20 }, (_, i) => `E${i + 1}`) });
const tblDown = S.updateTable(tblBig, { sides: 6 });
check("table edit: smaller die re-splits over 1..6, entries beyond the die dropped (entry-save convention)", tblDown.entries.length === 6 && tblDown.entries.map((e) => e.text).join(",") === "E1,E2,E3,E4,E5,E6" && tblDown.entries[0].minRoll === 1 && tblDown.entries[5].maxRoll === 6);
const tblDownFit = S.updateTable(S.buildTable({ name: "Fit", sides: 20, texts: ["a", "b", "c"] }), { sides: 6 });
check("table edit: smaller die with fewer entries than faces keeps all entries", tblDownFit.entries.length === 3 && tblDownFit.entries[2].maxRoll === 6);
check("table edit: invalid die values leave die and entries unchanged", S.updateTable(tblOrig, { sides: 0 }).sides === 20 && S.updateTable(tblOrig, { sides: "abc" }).entries === tblOrig.entries);

// ---------- loot item edit (name / rarity / charges) ----------
section("loot item edit");
const itemUpd = F.itemEditData({ name: "  Sunspike Dagger +1 ", rarity: "Very rare", charges: " 5 " });
check("loot edit: name goes on the document, trimmed", itemUpd.name === "Sunspike Dagger +1");
check("loot edit: rarity/charges addressed in the flags shape normalizeItem reads", itemUpd["flags.tableforge.rarity"] === "Very rare" && itemUpd["flags.tableforge.charges"] === "5");
const manualFlags = F.manualItemData({ name: "X", rarity: "Rare", charges: "3" }, "equipment").flags.tableforge;
check("loot edit: flag keys match the manual-create flags shape", Object.keys(manualFlags).includes("rarity") && Object.keys(manualFlags).includes("charges") && "flags.tableforge.rarity" in itemUpd && "flags.tableforge.charges" in itemUpd);
check("loot edit: update carries no ownership (visibility untouched)", !("ownership" in itemUpd) && Object.keys(itemUpd).length === 3);
const readBack = { name: itemUpd.name, flags: { tableforge: { rarity: itemUpd["flags.tableforge.rarity"], charges: itemUpd["flags.tableforge.charges"], attuned: false } } };
check("loot edit: round-trips through the flags shape (name/rarity/charges read back)", readBack.name === "Sunspike Dagger +1" && readBack.flags.tableforge.rarity === "Very rare" && readBack.flags.tableforge.charges === "5");
const itemCleared = F.itemEditData({ name: "Plain Rock", rarity: "", charges: "" });
check("loot edit: blank rarity/charges clear the flag values, blank name falls back", itemCleared["flags.tableforge.rarity"] === "" && itemCleared["flags.tableforge.charges"] === "" && F.itemEditData({}).name === "Unnamed item");

console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
