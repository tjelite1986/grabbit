"use strict";
// Adflix performer pictures from the library itself (3.1.2): the
// <actor><thumb> an .nfo carries and the `.actors/<Name>.jpg`
// convention. Local files are served only from inside the root; a
// remote thumb URL is classified, never hotlinked and never fetched
// by the scan. Synthetic names and files only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const lib = require("../adflix-library");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "grabbit-adflix-actors-"));
const outside = fs.mkdtempSync(path.join(os.tmpdir(), "grabbit-adflix-actors-out-"));
process.on("exit", () => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

function put(rel, body = "x") {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

const NFO = `<movie>
  <title>Synthetic One</title>
  <actor><name>Local Thumb</name><thumb>faces/local-thumb.jpg</thumb></actor>
  <actor><name>Remote Thumb</name><thumb>https://images.example.test/people/remote.jpg</thumb></actor>
  <actor><name>Actors Folder</name></actor>
  <actor><name>Both Sources</name><thumb>https://images.example.test/people/both.jpg</thumb></actor>
  <actor><name>No Picture</name></actor>
  <actor><name>Escape Artist</name><thumb>../../../../etc/passwd.jpg</thumb></actor>
  <actor><name>Absolute Path</name><thumb>/etc/passwd.jpg</thumb></actor>
  <actor><name>Script Scheme</name><thumb>javascript:alert(1)</thumb></actor>
</movie>`;
put("adults/Studio A/Synthetic One/Synthetic One.mp4", "film");
put("adults/Studio A/Synthetic One/Synthetic One.nfo", NFO);
put("adults/Studio A/Synthetic One/faces/local-thumb.jpg", "local-face");
put(".actors/Actors Folder.jpg", "actors-face");
put(".actors/Both Sources.png", "both-actors-face");
put("adults/.actors/Section Person.webp", "section-face");
put("adults/Studio A/.actors/Studio Person.jpg", "studio-face");
put(".actors/not-an-image.txt", "nope");
put(".actors/Actors Folder.txt", "nope");
fs.writeFileSync(path.join(outside, "secret.jpg"), "secret");
fs.symlinkSync(
  path.join(outside, "secret.jpg"),
  path.join(root, ".actors", "Linked Person.jpg"),
);
const NFO2 = `<movie><title>Synthetic Two</title>
  <actor><name>Section Person</name></actor>
  <actor><name>Studio Person</name></actor>
  <actor><name>Linked Person</name></actor>
</movie>`;
put("adults/Studio A/Synthetic Two.mp4", "film2");
put("adults/Studio A/Synthetic Two.nfo", NFO2);

test("parseNfo keeps actor thumbs, classified, and drops unsafe ones", () => {
  const n = lib.parseNfo(NFO);
  assert.deepEqual(n.actors, [
    "Local Thumb", "Remote Thumb", "Actors Folder", "Both Sources",
    "No Picture", "Escape Artist", "Absolute Path", "Script Scheme",
  ]);
  assert.deepEqual(n.actorThumbs["Local Thumb"],
    { kind: "local", path: "faces/local-thumb.jpg" });
  assert.deepEqual(n.actorThumbs["Remote Thumb"],
    { kind: "remote", url: "https://images.example.test/people/remote.jpg" });
  // The escape path is still a relative path at parse time; the scan
  // drops it because it climbs out of the root (pinned below).
  assert.equal(n.actorThumbs["Escape Artist"].kind, "local");
  assert.equal(n.actorThumbs["Absolute Path"], undefined);
  assert.equal(n.actorThumbs["Script Scheme"], undefined);
  assert.equal(n.actorThumbs["No Picture"], undefined);
});

test("classifyActorThumb refuses schemes, credentials and non-images", () => {
  for (const bad of [
    "", null, "file:///etc/passwd", "data:image/png;base64,x",
    "https://user:pass@example.test/a.jpg",
    "https://example.test/a.html",
    "C:\\faces\\a.jpg", "faces\\a.jpg", "faces/a.txt", "/a.jpg",
    "https://", "a/b/c/d/e/f/g/h/i.jpg",
  ]) {
    assert.equal(lib.classifyActorThumb(bad), null, String(bad));
  }
  assert.deepEqual(lib.classifyActorThumb("../../.actors/Jane Doe.jpg"),
    { kind: "local", path: "../../.actors/Jane Doe.jpg" });
  assert.equal(lib.classifyActorThumb("http://example.test/face").kind, "remote",
    "an extensionless remote path is allowed; the fetch checks the bytes");
});

test("the scan resolves local thumbs root-relative and drops escapes", () => {
  const items = lib.scanLibrary(root);
  const one = items.find((i) => i.title === "Synthetic One");
  const byName = Object.fromEntries(one.actorDetails.map((d) => [d.name, d]));
  assert.equal(byName["Local Thumb"].thumbLocal,
    "adults/Studio A/Synthetic One/faces/local-thumb.jpg");
  assert.equal(byName["Remote Thumb"].thumbRemote,
    "https://images.example.test/people/remote.jpg");
  assert.equal(byName["Escape Artist"].thumbLocal, null);
  assert.equal(byName["No Picture"].thumbLocal, null);
  assert.equal(byName["No Picture"].thumbRemote, null);
});

test(".actors folders are found at root, section and studio level", () => {
  const map = lib.scanActorImages(root);
  assert.equal(map.get("actors folder"), ".actors/Actors Folder.jpg");
  assert.equal(map.get("section person"), "adults/.actors/Section Person.webp");
  assert.equal(map.get("studio person"), "adults/Studio A/.actors/Studio Person.jpg");
  assert.equal(map.has("not-an-image"), false);
});

test("performer image priority: nfo thumb over .actors, named cast only", () => {
  const l = lib.createLibrary(root);
  assert.deepEqual(l.performerImageSource("Local Thumb"),
    { kind: "local", rel: "adults/Studio A/Synthetic One/faces/local-thumb.jpg", via: "nfo" });
  assert.deepEqual(l.performerImageSource("Both Sources"),
    { kind: "remote", url: "https://images.example.test/people/both.jpg", via: "nfo" },
    "the .nfo thumb outranks the .actors file");
  assert.deepEqual(l.performerImageSource("Actors Folder"),
    { kind: "local", rel: ".actors/Actors Folder.jpg", via: "actors" });
  assert.equal(l.performerImageSource("No Picture"), null);
  assert.equal(l.performerImageSource("Not In Any Cast"), null,
    "a name no listed film reports never resolves, even with a file present");
  assert.equal(l.performerImageSource(""), null);
  assert.equal(l.performerImageSource(null), null);
  assert.deepEqual(l.performerImageKinds(), {
    "Local Thumb": "nfo",
    "Remote Thumb": "nfo",
    "Actors Folder": "actors",
    "Both Sources": "nfo",
    "Section Person": "actors",
    "Studio Person": "actors",
    // "Linked Person" is absent: a symlink is not a regular file, so
    // the .actors scan never lists it in the first place.
  });
});

test("resolvePerformerImage serves inside-root files and refuses links out", () => {
  const l = lib.createLibrary(root);
  assert.equal(fs.readFileSync(l.resolvePerformerImage("Local Thumb"), "utf8"), "local-face");
  assert.equal(fs.readFileSync(l.resolvePerformerImage("Actors Folder"), "utf8"), "actors-face");
  assert.equal(l.resolvePerformerImage("Remote Thumb"), null,
    "remote thumbs are the server cache's job, not a file path");
  assert.equal(l.resolvePerformerImage("Linked Person"), null,
    "a symlink out of the root is refused");
  assert.equal(l.resolvePerformerImage("No Picture"), null);
  assert.equal(l.resolvePerformerImage("../../etc/passwd"), null);
});
