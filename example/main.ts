import { readFileSync } from "node:fs";
import { Parser, Store } from "n3";
import { RecordShape } from "./music.shapes.ttl";

const data = readFileSync(new URL("./data.ttl", import.meta.url), "utf8");
const store = new Store(new Parser().parse(data));

// A missing release date keeps Smile out of the results. We can still
// print Surf's Up and report the error below.
const { values: records, errors } = RecordShape.safeAll(store);

for (const { title, artist, issued, tracks } of records) {
  console.log(`${title}, by ${artist.name} (${issued.value.slice(0, 4)})`);

  for (const track of tracks.toSorted((a, b) => a.number - b.number)) {
    const songwriters = track.songwriters.map((person) => person.name).join(", ");
    console.log(`  ${track.number}. ${track.title} (${songwriters})`);
  }
}

for (const error of errors) console.warn(`Skipped: ${error.message}`);
