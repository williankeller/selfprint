import type { Answer, Claim, Contradiction, LayerId } from "@/types/model";
import { LAYERS } from "@/engine/layers";
import { PROMPTS } from "@/prompts";

/**
 * Export assembly (spec §8, §10). The persona file is a FIXED template filled
 * with confirmed claims - no model rewrites the user's claims at export time.
 * Name redaction is plain string matching. All deterministic code, no AI.
 */
export interface ExportOptions {
  /** Replace other people's names with a neutral role. On by default. */
  redactNames: boolean;
  /**
   * Include claims the model inferred. On by default: the user confirmed each
   * one, so leaving them out silently would lose part of the profile.
   */
  includeInferred: boolean;
  /** Include the Voice layer's writing samples, in the user's exact words. */
  includeSamples: boolean;
}

export const DEFAULT_EXPORT_OPTIONS: ExportOptions = {
  redactNames: true,
  includeInferred: true,
  includeSamples: true,
};

/** Order of layers as they appear in the persona template. */
const SECTION_ORDER: LayerId[] = [
  "facts",
  "stories",
  "values",
  "triggers",
  "contradictions",
  "voice",
];

const PLACEHOLDER: Record<LayerId, string> = {
  facts: "{{facts}}",
  stories: "{{stories}}",
  values: "{{values}}",
  triggers: "{{triggers}}",
  contradictions: "{{contradictions}}",
  voice: "{{voice}}",
};

const REDACTION = "a close friend";

/** Whether a claim belongs in an export (spec §8): active, and not inferred
 * unless the user opted in. */
function includeClaim(c: Claim, options: ExportOptions): boolean {
  return (
    c.status === "active" &&
    (c.confidence !== "inferred" || options.includeInferred)
  );
}

/**
 * Replace each listed name (whole word, case-insensitive) with a role. Word
 * edges are Unicode-aware: `\b` misses names like "Zoë" or "Álvaro".
 */
function redact(text: string, names: string[]): string {
  let out = text;
  for (const name of names) {
    const trimmed = name.trim();
    if (!trimmed) continue;
    const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(
      new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, "giu"),
      REDACTION,
    );
  }
  return out;
}

/**
 * Contradictions as lines for layer 05. Each quotes both claims, so it is only
 * included when both are: it must not leak a claim the export left out.
 */
function contradictionLines(
  input: { claims: Claim[]; contradictions: Contradiction[] },
  options: ExportOptions,
  names: string[],
): string[] {
  const byId = new Map(
    input.claims.filter((c) => includeClaim(c, options)).map((c) => [c.id, c]),
  );
  return input.contradictions.flatMap((k) => {
    const [a, b] = k.claimIds.map((id) => byId.get(id));
    if (!a || !b) return [];
    const note = k.note.trim() ? ` ${k.note.trim()}` : "";
    return [redact(`Both are true: "${a.text}" and "${b.text}"${note}`, names)];
  });
}

/** Answers that are writing samples: the exact text the user would send. */
function voiceSamples(answers: Answer[], options: ExportOptions): Answer[] {
  if (!options.includeSamples) return [];
  return answers.filter(
    (a) =>
      a.layer === "voice" &&
      a.questionType === "voice_sample" &&
      !a.private &&
      a.text.trim().length > 0,
  );
}

function sampleBlock(a: Answer, names: string[]): string {
  const quoted = redact(a.text.trim(), names)
    .split("\n")
    .map((l) => `> ${l}`.trimEnd())
    .join("\n");
  return `Asked: ${a.questionText}\n\n${quoted}`;
}

export interface PersonaInput {
  name: string;
  claims: Claim[];
  contradictions: Contradiction[];
  answers: Answer[];
  /** Names to redact (used only when options.redactNames is true). */
  nameList: string[];
  options?: ExportOptions;
}

/** Build persona.md from confirmed claims (spec §8 template). */
export function buildPersonaMarkdown(input: PersonaInput): string {
  const options = input.options ?? DEFAULT_EXPORT_OPTIONS;
  const names = options.redactNames ? input.nameList : [];

  const section = (layer: LayerId): string => {
    const lines = input.claims
      .filter((c) => c.layer === layer && includeClaim(c, options))
      .map((c) => `- ${redact(c.text, names)}`);
    if (layer === "contradictions") {
      lines.push(
        ...contradictionLines(input, options, names).map((l) => `- ${l}`),
      );
    }
    return lines.length > 0 ? lines.join("\n") : "_Not covered yet._";
  };

  const samples = voiceSamples(input.answers, options);
  const values: Record<string, string> = {
    "{{name}}": redact(input.name || "this person", names),
    "{{voice_samples}}":
      samples.length > 0
        ? [
            "\n### Writing samples, in their exact words",
            ...samples.map((a) => sampleBlock(a, names)),
          ].join("\n\n")
        : "",
  };
  for (const layer of SECTION_ORDER) values[PLACEHOLDER[layer]] = section(layer);

  // One pass with a function replacer: the user's text is inserted verbatim,
  // even if it contains "$&" or something that looks like a placeholder.
  const out = PROMPTS.personaTemplate.replace(
    /\{\{\w+\}\}/g,
    (token) => values[token] ?? token,
  );
  return out.trimEnd() + "\n";
}

export interface ExportCounts {
  claims: number;
  contradictions: number;
  samples: number;
  /** Confirmed claims this export leaves out, by reason. */
  inferredLeftOut: number;
  flaggedLeftOut: number;
}

/** What an export would include and leave out, for the UI. */
export function countExport(
  input: Pick<PersonaInput, "claims" | "contradictions" | "answers">,
  options: ExportOptions,
): ExportCounts {
  return {
    claims: input.claims.filter((c) => includeClaim(c, options)).length,
    contradictions: contradictionLines(input, options, []).length,
    samples: voiceSamples(input.answers, options).length,
    inferredLeftOut: input.claims.filter(
      (c) => c.status === "active" && !includeClaim(c, options),
    ).length,
    flaggedLeftOut: input.claims.filter((c) => c.status === "flagged").length,
  };
}

// ---- Full profile folder (spec §8, §9) -------------------------------------

export type ProfileFolderInput = PersonaInput;

/** One Markdown file per layer, with evidence and confidence (spec §9). */
function buildLayerMarkdown(
  layer: LayerId,
  input: ProfileFolderInput,
  names: string[],
  options: ExportOptions,
): string {
  const def = LAYERS.find((l) => l.id === layer)!;
  const answersById = new Map(input.answers.map((a) => [a.id, a]));
  const claims = input.claims.filter(
    (c) => c.layer === layer && includeClaim(c, options),
  );

  const conflicts =
    layer === "contradictions" ? contradictionLines(input, options, names) : [];
  const samples = layer === "voice" ? voiceSamples(input.answers, options) : [];

  const lines: string[] = [`# ${def.num} · ${def.name}`, ""];
  if (claims.length + conflicts.length + samples.length === 0) {
    lines.push("_Not covered yet._", "");
    return lines.join("\n");
  }
  for (const c of claims) {
    lines.push(`## ${redact(c.text, names)}`);
    lines.push(`- Confidence: ${c.confidence}${c.singleSource ? " (from one answer)" : ""}`);
    if (c.quote) lines.push(`- Quote: "${redact(c.quote, names)}"`);
    const evidence = c.evidenceAnswerIds
      .map((id) => answersById.get(id))
      .filter((a): a is Answer => a !== undefined && !a.private);
    for (const a of evidence) {
      lines.push(`- Evidence: ${redact(a.text, names)}`);
    }
    lines.push("");
  }
  for (const l of conflicts) lines.push(`- ${l}`, "");
  if (samples.length > 0) lines.push("## Writing samples", "");
  for (const a of samples) lines.push(sampleBlock(a, names), "");
  return lines.join("\n");
}

/** Build the full profile folder as a path→contents map (spec §9 layout). */
export function buildProfileFiles(
  input: ProfileFolderInput,
): Record<string, string> {
  const options = input.options ?? DEFAULT_EXPORT_OPTIONS;
  const names = options.redactNames ? input.nameList : [];
  const files: Record<string, string> = {};
  for (const layer of SECTION_ORDER) {
    const def = LAYERS.find((l) => l.id === layer)!;
    files[`selfprint/profile/${def.num}-${layer}.md`] = buildLayerMarkdown(
      layer,
      input,
      names,
      options,
    );
  }
  files["selfprint/persona.md"] = buildPersonaMarkdown({
    ...input,
    options,
  });
  return files;
}
