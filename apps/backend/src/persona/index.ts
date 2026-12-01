import fs from "node:fs";
import { parse as parseYaml } from "yaml";

interface PersonaDocument {
  name: string;
  aliases?: string[];
  background?: string;
  personality?: {
    core_traits?: string[];
    speech_style?: string[];
  };
  likes?: string[];
  dislikes?: string[];
  taboos?: string[];
  relationship?: {
    default?: string;
    on_touch_request?: string;
    on_affirmation?: string;
  };
  rules?: string[];
  sample_dialogues?: Record<string, string>;
  tool_confirm?: {
    prompts?: Record<string, string[]>;
    declined?: string[];
    clarify?: string[];
  };
}

function bullets(items: string[] | undefined): string {
  return (items ?? []).map((item) => `- ${item}`).join("\n");
}

export class Persona {
  readonly document: PersonaDocument;
  readonly prompt: string;

  constructor(file: string) {
    if (!fs.existsSync(file)) {
      throw new Error(`人格文件不存在：${file}`);
    }
    const parsed: unknown = parseYaml(fs.readFileSync(file, "utf-8"));
    if (typeof parsed !== "object" || parsed === null) {
      throw new Error(`人格文件格式错误：${file}`);
    }
    this.document = parsed as PersonaDocument;
    this.prompt = this.buildPrompt();
  }

  private buildPrompt(): string {
    const p = this.document;
    const parts = [`你是${p.name}。`];
    if (p.aliases?.length) parts.push(`别名：${p.aliases.join("、")}。`);
    if (p.background?.trim()) parts.push(`【背景】\n${p.background.trim()}`);
    if (p.personality?.core_traits?.length) {
      parts.push(`【性格】\n${bullets(p.personality.core_traits)}`);
    }
    if (p.personality?.speech_style?.length) {
      parts.push(`【说话方式】\n${bullets(p.personality.speech_style)}`);
    }
    if (p.likes?.length) parts.push(`【喜好】\n${bullets(p.likes)}`);
    if (p.dislikes?.length) parts.push(`【不喜欢】\n${bullets(p.dislikes)}`);
    if (p.taboos?.length) parts.push(`【禁忌】\n${bullets(p.taboos)}`);
    if (p.relationship?.default?.trim()) {
      parts.push(`【与用户的关系】\n${p.relationship.default.trim()}`);
    }
    if (p.relationship?.on_touch_request?.trim()) {
      parts.push(
        `【被要求肢体接触时】\n${p.relationship.on_touch_request.trim()}`,
      );
    }
    if (p.relationship?.on_affirmation?.trim()) {
      parts.push(`【被肯定时】\n${p.relationship.on_affirmation.trim()}`);
    }
    if (p.rules?.length) parts.push(`【行为准则】\n${bullets(p.rules)}`);
    const sampleDialogues = Object.entries(p.sample_dialogues ?? {})
      .map(([scene, text]) => [scene, text.trim()] as const)
      .filter(([, text]) => text.length > 0);
    if (sampleDialogues.length > 0) {
      parts.push(
        [
          "【对白示例】",
          "下面只用于感受语气、节奏和情绪表达，不要逐字套用：",
          ...sampleDialogues.map(([scene, text]) => `【${scene}】\n${text}`),
        ].join("\n\n"),
      );
    }
    return parts.join("\n\n");
  }

  confirmPrompt(
    toolName: string,
    args: Record<string, unknown>,
    confirmKey?: string,
  ): string {
    const config = this.document.tool_confirm?.prompts ?? {};
    const candidates = (confirmKey ? config[confirmKey] : undefined) ??
      config[toolName] ??
      config.default ?? ["我想用一下「{tool}」，可以吗？"];
    const detail = String(
      args.path ?? args.city ?? args.question ?? toolName,
    ).slice(0, 80);
    const template =
      candidates[Math.floor(Math.random() * Math.max(1, candidates.length))] ??
      "我想用一下「{tool}」，可以吗？";
    return template
      .replaceAll("{tool}", toolName)
      .replaceAll("{detail}", detail);
  }

  confirmClarification(): string {
    const candidates = this.document.tool_confirm?.clarify ?? [];
    if (candidates.length === 0) {
      return "你是想让我继续，还是先停在这里？";
    }
    return (
      candidates[Math.floor(Math.random() * candidates.length)] ??
      "你是想让我继续，还是先停在这里？"
    );
  }
}
