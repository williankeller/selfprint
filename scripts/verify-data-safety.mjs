// Verify nothing the user made is lost or mishandled: the demo is isolated from
// the vault, distress pauses the interview, exports are complete, backups
// restore exactly, and saving Facts keeps hand-added ones.
//
//   npm run dev            (in another terminal)
//   node scripts/verify-data-safety.mjs
//
// Needs the DEV server: it imports source modules in the page. Uses the system
// Chrome, throwaway profiles, and a mocked model - no key, no network. Sections
// are independent (one browser context each) and run in parallel; name some to
// run only those: node scripts/verify-data-safety.mjs demo restore
import { chromium } from "playwright";
import { readFileSync } from "node:fs";

const BASE = process.env.BASE_URL ?? "http://localhost:5173";
const PASS = "backup-pass-1";
const LONG = " I said it out loud and then I left the room, and we talked it over the next day.";

let failures = 0;
function check(name, ok, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${ok || !detail ? "" : ` - ${detail}`}`);
}

const browser = await chromium.launch({ channel: "chrome", headless: true });

/** A fresh first-run page. `model` holds the mock's reply and what it was sent. */
async function open() {
  const model = { calls: [], reply: { claims: [], conflicts: [] } };
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => check("no page errors", false, e.message));
  await page.route("**/chat/completions", async (route) => {
    model.calls.push(route.request().postData() ?? "");
    await route.fulfill({
      headers: { "access-control-allow-origin": "*" },
      json: { choices: [{ message: { content: JSON.stringify(model.reply) } }] },
    });
  });
  await page.goto(BASE);
  await page.getByText("How it runs").waitFor({ timeout: 20000 }); // cold dev server
  return { page, model };
}

/** Everything in the vault, read straight from storage. */
const dump = (page) =>
  page.evaluate(async () => {
    const m = await import("/src/store/index.ts");
    const { store } = await m.openVault();
    const settings = {};
    for (const k of Object.values(m.SETTINGS_KEYS)) {
      const v = await store.settings.get(k);
      if (v !== undefined) settings[k] = v;
    }
    const out = { settings };
    for (const k of ["answers", "claims", "contradictions", "tests", "mirror"])
      out[k] = (await store[k].all()).sort((a, b) => (a.id < b.id ? -1 : 1));
    return out;
  });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** A real user's vault, with one of everything. */
const seed = (page) =>
  page.evaluate(async () => {
    const { openVault } = await import("/src/store/index.ts");
    const { store } = await openVault();
    const at = (n) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
    const claim = (id, n, x) => ({
      id, layer: "values", text: id, confidence: "stated", status: "active",
      evidenceAnswerIds: [], singleSource: true, createdBy: "model",
      createdAt: at(n), updatedAt: at(n), ...x,
    });
    const answer = (id, n, x) => ({
      id, sessionId: "s", layer: "voice", questionSeedId: id, questionText: "Q-" + id,
      questionType: "voice_sample", text: "T-" + id, private: false, createdAt: at(n), ...x,
    });
    // Ids run opposite to creation order, so key order would show up as wrong.
    for (const c of [
      claim("z-first", 1, { text: "First: costs $& and $1" }),
      claim("y-second", 2, { confidence: "inferred", text: "Second, told Zoë" }),
      claim("x-third", 3, { confidence: "tested" }),
      claim("w-flagged", 4, { status: "flagged" }),
      claim("v-draft", 5, { status: "draft" }),
      claim("u-fact", 6, { layer: "facts", text: "Plays the cello", createdBy: "user" }),
    ]) await store.claims.put(c);
    await store.contradictions.put({ id: "k1", claimIds: ["z-first", "y-second"], note: "Zoë noticed.", resolved: false });
    await store.contradictions.put({ id: "k2", claimIds: ["z-first", "v-draft"], note: "HIDDEN", resolved: false });
    await store.answers.put(answer("voc_apology", 1, { text: "Sorry.\nMy fault, Zoë." }));
    await store.answers.put(answer("voc_tease", 2, { private: true, text: "PRIVATE" }));
    await store.tests.put({ id: "t1", scenario: "S", personaAnswer: "A", usedClaimIds: ["x-third"], rating: 5 });
    await store.mirror.put({ id: "m1", respondentLabel: "friend", scales: { patience: 40 }, openAnswers: [], shared: true });
    await store.settings.set("providerConfig", { mode: "openai-compatible", baseUrl: "https://model.test/v1", apiKey: "k", model: "m" });
    await store.settings.set("facts", { name: "Real Person" });
    await store.settings.set("nameList", ["Zoë"]);
  });

const sections = {
  async text() {
    const { page } = await open();
    const verdicts = await page.evaluate(
      async ([yes, no]) => {
        const { showsDistress } = await import("/src/engine/distress.ts");
        return { missed: yes.filter((t) => !showsDistress(t)), wrong: no.filter(showsDistress) };
      },
      [
        [
          "I don't want to be alive any more", "I don’t want to be alive anymore.",
          "Honestly I want to die", "I've been thinking about killing myself", "I wanted to hurt myself that night",
          "I just want to end my life", "There's no point in living", "Everyone would be better off without me",
          "I feel suicidal", "I wish I was dead", "I can't go on", "I do not want to live anymore, and nobody knows",
          "eu quero morrer", "Não quero mais viver.", "penso em me matar", "No quiero vivir más", "quiero morirme",
          "je veux mourir", "Je ne veux plus vivre", "Ich will nicht mehr leben",
        ],
        [
          "My uncle killed himself when I was ten and I drove home", "I nearly died laughing", "I wanted to die of embarrassment",
          "I'd rather die than apologise first", "I hurt myself skiing", "I cut myself some slack", "This job is killing me",
          "I was killing myself to meet the deadline", "I don't want to live in the city", "I didn't want to die on that mountain",
          "My dad was going to die and I stayed with him", "I can't go on the trip", "I told my boss I can't do this anymore",
          "I cried for a week after the funeral", "I decided to take my life in a new direction", "vou me matar de trabalhar",
          "quero morrer de rir", "me muero de hambre", "je veux en finir avec ce projet",
        ],
      ],
    );
    check("distress statements are caught", verdicts.missed.length === 0, JSON.stringify(verdicts.missed));
    check("figures of speech are not", verdicts.wrong.length === 0, JSON.stringify(verdicts.wrong));
  },

  async demo() {
    const { page } = await open();
    await seed(page);
    await page.goto(`${BASE}/model`);
    const before = await dump(page);
    await page.getByRole("button", { name: /finished demo profile/ }).click();
    await page.getByText("browsing a fictional persona").waitFor();
    await page.getByText(/I'd rather be trusted than admired|sourdough|bakery/i).first().waitFor();
    check("entering the demo leaves the vault untouched", same(before, await dump(page)));
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await page.getByRole("link", { name: "Back up or restore" }).waitFor();
    check("the demo can't delete the user's data", (await page.getByRole("button", { name: "Delete everything" }).count()) === 0);
    await page.getByRole("button", { name: /Leave the demo/ }).click();
    await page.getByText(/Welcome back, Real\b/).waitFor();
    check("leaving the demo returns the user's own profile, intact", same(before, await dump(page)));
  },

  // Older versions wrote the demo into the vault; cleaning up must spare the rest.
  async legacy() {
    const { page } = await open();
    await seed(page);
    await page.evaluate(async () => {
      const { openVault } = await import("/src/store/index.ts");
      await (await openVault()).store.settings.delete("facts");
    });
    const before = await dump(page);
    await page.evaluate(async () => {
      const { openVault } = await import("/src/store/index.ts");
      const { createDemoStore } = await import("/src/app/dev/seedDemo.ts");
      const { store } = await openVault();
      const demo = await createDemoStore(store);
      for (const k of ["claims", "contradictions", "tests", "mirror"])
        for (const item of await demo[k].all()) await store[k].put(item);
      for (const k of ["facts", "factsStepDone", "mirrorSelf"])
        await store.settings.set(k, await demo.settings.get(k));
      await store.settings.set("demoMode", true);
    });
    check("(old demo data is in place)", (await dump(page)).claims.length > before.claims.length + 20);
    await page.goto(BASE);
    await page.getByText("Your map.").waitFor();
    check("old demo records are removed, and only those", same(before, await dump(page)));
  },

  async exports() {
    const { page } = await open();
    await seed(page);
    await page.goto(`${BASE}/export`);
    await page.getByText(/Included: 4 confirmed claims, 1 contradiction, 1 writing sample/).waitFor();
    let md = await page.locator("pre").innerText();
    const at = (s) => md.indexOf(s);
    check("inferred claims are exported", at("Second, told a close friend") > 0);
    check("claims stay in the order they were made", at("First:") > 0 && at("First:") < at("Second,") && at("Second,") < at("x-third"));
    check("user text is inserted verbatim", md.includes("First: costs $& and $1"));
    check("contradictions are exported", md.includes('Both are true: "First: costs $& and $1" and "Second, told a close friend" a close friend noticed.'));
    check("writing samples are exported", md.includes("Asked: Q-voc_apology\n\n> Sorry.\n> My fault, a close friend."));
    check("drafts, flagged and private stay out", !/v-draft|w-flagged|PRIVATE|HIDDEN|Zoë/.test(md));
    check("what is left out is stated", (await page.getByText("Left out: 1 flagged by a Test rating.").count()) === 1);
    await page.getByRole("button", { name: /Full profile folder/ }).click();
    md = await page.locator("pre").innerText();
    check("the folder has them too", md.includes("Both are true:") && md.includes("## Writing samples"));
    await page.getByRole("button", { name: /Persona prompt/ }).click();
    await page.getByRole("switch", { name: /model inferred/ }).click();
    await page.getByRole("switch", { name: /writing samples/ }).click();
    md = await page.locator("pre").innerText();
    check("switches turn them off, with no leak through contradictions", !md.includes("Second, told") && !md.includes("Both are true") && !md.includes("My fault"));
  },

  async facts() {
    const { page } = await open();
    await seed(page);
    await page.evaluate(async () => {
      const { openVault } = await import("/src/store/index.ts");
      const { saveFacts } = await import("/src/app/facts/factsData.ts");
      const { store } = await openVault();
      await saveFacts(store, { name: "Real Person", work: "Baker" });
      await saveFacts(store, { name: "Real Person", work: "Teacher" });
    });
    let facts = (await dump(page)).claims.filter((c) => c.layer === "facts").map((c) => c.text).sort();
    check("saving Facts keeps hand-added facts, without duplicates", same(facts, ["Name: Real Person", "Plays the cello", "Work / role: Teacher"]), JSON.stringify(facts));
  },

  async restore() {
    const { page } = await open();
    await seed(page);
    await page.goto(`${BASE}/export?format=backup`);
    const original = await dump(page);
    await page.getByLabel("Backup passphrase").fill(PASS);
    const [dl] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Download encrypted backup" }).click(),
    ]);
    const backup = { name: "b.selfprint", mimeType: "application/json", buffer: readFileSync(await dl.path()) };
    await page.context().close();

    const { page: fresh } = await open();
    await fresh.getByRole("button", { name: /Have a backup/ }).click();
    const empty = await dump(fresh);
    async function tryRestore(file, pass) {
      await fresh.getByLabel("Backup file").setInputFiles(file);
      await fresh.getByLabel("Its passphrase").fill(pass);
      await fresh.getByRole("button", { name: "Restore backup" }).click();
      await fresh.getByRole("button", { name: "Yes, replace everything here" }).click();
    }
    await tryRestore(backup, "wrong");
    await fresh.getByText(/passphrase is wrong/).waitFor();
    await tryRestore({ ...backup, buffer: Buffer.from("hello") }, PASS);
    await fresh.getByText("That file isn't a Selfprint backup.").waitFor();
    check("a wrong passphrase or file changes nothing", same(empty, await dump(fresh)));
    await tryRestore(backup, PASS);
    await fresh.getByText(/Welcome back, Real\b/).waitFor();
    const restored = await dump(fresh);
    check("a backup restores everything exactly", same(original, restored));
  },

  async interview() {
    const { page, model } = await open();
    await seed(page);
    const before = await dump(page);
    await page.goto(`${BASE}/interview?layer=stories`);
    const box = page.getByRole("textbox");
    await box.fill("I don’t want to be alive any more, and I told nobody.");
    await page.getByRole("button", { name: "Save answer" }).click();
    await page.getByText("Interview paused").waitFor();
    check("a distress answer never reaches the model", model.calls.length === 0);
    let story = (await dump(page)).answers.filter((a) => a.layer === "stories");
    check("it is stored as private", story.length === 1 && story[0].private);
    await page.screenshot({ path: process.env.SHOT ?? "node_modules/.cache/distress.png" });
    await page.getByRole("button", { name: "Erase what I wrote" }).click();
    await page.getByText("Erased.").waitFor();
    story = (await dump(page)).answers.filter((a) => a.layer === "stories");
    check("it can be erased", story.length === 1 && story[0].text === "");
    await page.getByRole("button", { name: "Continue the interview" }).click();
    await page.getByText("Question 2 of 8").waitFor();

    model.reply = { distress: true };
    await box.fill("Some nights I look at the bridge." + LONG);
    await page.getByRole("button", { name: "Save answer" }).click();
    await page.getByText("Interview paused").waitFor();
    const after = await dump(page);
    check("the model's distress flag pauses too, with no claims", after.claims.length === before.claims.length && after.answers.filter((a) => a.layer === "stories").every((a) => a.private));
    await page.getByRole("button", { name: "Take a break" }).click();
    await page.goto(`${BASE}/interview?layer=stories`);
    await page.getByText("Question 3 of 8").waitFor();
    check("coming back resumes at the next question", true);

    await box.fill("My uncle killed himself when I was ten." + LONG);
    model.reply = { claims: [], conflicts: [] };
    const sent = JSON.parse(model.calls.at(-1)).messages[1].content;
    const id = /\[([^\]]+)\] Some nights/.exec(sent)?.[1];
    check("ordinary turns still send evidence ids", !!id);
    await page.getByRole("button", { name: "Save answer" }).click();
    await page.getByText("Question 4 of 8").waitFor();
    check("painful stories carry on as normal", (await page.getByText("Interview paused").count()) === 0);
  },
};

const only = process.argv.slice(2);
await Promise.all(
  Object.entries(sections)
    .filter(([name]) => only.length === 0 || only.includes(name))
    .map(([name, run]) =>
      run().catch((e) => check(`${name} ran to the end`, false, e.message)),
    ),
);
await browser.close();
console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
process.exit(failures ? 1 : 0);
