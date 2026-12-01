import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { Persona } from "./index.js";

const personaFile = fileURLToPath(new URL("./persona.yaml", import.meta.url));

describe("Persona prompt", () => {
  it("injects dialogue samples and keeps friend-style length guidance", () => {
    const persona = new Persona(personaFile);

    expect(persona.prompt).toContain("【对白示例】");
    expect(persona.prompt).toContain("【on_shared_day】");
    expect(persona.prompt).toContain("两到五段");
    expect(persona.prompt).not.toContain("回复简洁，通常一到三句");
    expect(persona.prompt).not.toContain("作为客服");
  });
});
