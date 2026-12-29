// The café's files fit the code that names them, and none carries a picture the app could not open.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { expect, it } from "vitest";
import { BAR_LOOK, LEAD_LOOK, LOOKS } from "./people";
import { SEATS } from "./places";

const DIR = fileURLToPath(new URL("./art/", import.meta.url)), files = readdirSync(DIR), LOOKED = [LEAD_LOOK, BAR_LOOK, ...LOOKS];
function read(name) { const file = readFileSync(DIR + name); return JSON.parse(file.subarray(20, 20 + file.readUInt32LE(12)).toString()); }

it("no model carries a picture, and every surface can take one", () => {
  for (const name of files.filter((file) => file.endsWith(".glb"))) {
    const model = read(name); expect(model.images ?? [], name).toEqual([]);
    for (const part of (model.meshes ?? []).flatMap((mesh) => mesh.primitives)) expect(Object.keys(part.attributes), name).toContain("TEXCOORD_0");
  }
});
it("every person has their pictures and the bones the code turns", () => {
  expect(LOOKS.length).toBe(SEATS.length);
  for (const look of LOOKED) {
    const model = read(`person_${look}.glb`), bones = model.nodes.map((node) => node.name);
    expect(bones).toEqual(expect.arrayContaining(["Bip01_Head", "Bip01_MJaw"]));
    for (const { name } of model.materials) expect(files).toEqual(expect.arrayContaining([`${name}.webp`, ...(name.endsWith("_opacity") ? [] : [`${name}_n.webp`])]));
  }
});
it("movements exist for both bodies and move only bones people have", () => {
  const clips = read("clips.glb"), bones = new Set(read(`person_${LEAD_LOOK}.glb`).nodes.map((node) => node.name)), names = clips.animations.map((clip) => clip.name);
  for (const pose of ["idle", "work", "talk", "listen", "sit", "walk", "wave", "sad"]) expect(names).toEqual(expect.arrayContaining([`f_${pose}`, `m_${pose}`]));
  expect(names).toContain("m_bar");
  const fun = read("fun.glb"), extra = fun.animations.map((clip) => clip.name);
  for (const pose of ["laugh", "drink", "phone", "stretch", "cheer", "hooray", "dance", "silly"]) expect(extra).toEqual(expect.arrayContaining([`f_${pose}`, `m_${pose}`]));
  expect(fun.animations.flatMap((clip) => clip.channels).map((channel) => fun.nodes[channel.target.node].name).filter((name) => !bones.has(name))).toEqual([]);
  expect(clips.animations.flatMap((clip) => clip.channels).map((channel) => clips.nodes[channel.target.node].name).filter((name) => !bones.has(name))).toEqual([]);
});
