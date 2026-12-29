/**
 * Distress check (spec §3 rule 10). Plain code that runs on this device BEFORE
 * an answer goes to any model, so it works the same with every provider and
 * nothing it catches is sent anywhere.
 *
 * It looks for first-person statements about not wanting to live or about
 * self-harm. It is deliberately narrow: stories about other people ("my uncle
 * killed himself") and figures of speech ("I nearly died laughing") are normal
 * interview answers. It will miss indirect wording; the distiller is a second
 * check (it returns `distress: true` instead of claims). Neither is a
 * diagnosis, and the cost of a false alarm is only a pause.
 */
const PATTERNS: RegExp[] = [
  // English
  /\bkill(ing)? myself\b(?! (laughing|with laughter|working|trying|to (make|meet|get|finish)))/,
  /\bharm(ing)? myself\b|\bi self[- ]harm|\bmy (suicide|self[- ]harm)\b/,
  /\b(want|wanted|wanting|going|urge|thinking (of|about)|thought (of|about)|feel like|planning) (to )?(hurt|hurting|cut|cutting) myself\b(?! (off|out|some|a|in|from)\b)/,
  /\b(end|ending|taking) my (own )?life\b|\btake my (own )?life\b(?! (in|into|seriously|back|to|as)\b)/,
  /\bi\b[^.!?]{0,25}(?<!\b(don't|dont|didn't|didnt|not|never) (really )?)\b(want|wanted|wanting|plan|planning|hope|wish i could) (to )?die\b(?! (of|from|laughing|on)\b)/,
  /\bwish(ed)? i (was|were|had) (dead|never been born)\b/,
  /\b(don't|dont|do not|didn't|didnt|did not|no longer) (really )?(want|wish) to (be alive|live|be here|exist|wake up)( like this)?( any ?more| any longer)?(?= *([.,;!?]|$|and\b|but\b|because\b))/,
  /\b(no|isn't any|not any|any) (point|reason) (in |to |for )?(living|live|being alive|be alive|(going|go|carrying|carry) on)\b(?! (the|a|with|about|to)\b)/,
  /\bi can('t|not|t) go on\b(?! (the|a|about|to|holiday|vacation)\b)/,
  /\b(i'm|i am|im|i feel|i felt|i've been|i was|feeling) (\w+ )?suicidal\b/,
  /\b(everyone|everybody|the world|people|they|my (family|kids|children|wife|husband|partner|parents|friends))('d| would| will|'ll)? be better off without me\b/,
  // Portuguese
  /(?<!\bnao )\b(quero|queria|vou|vontade de|penso em|pensei em|pensando em) (me matar|me cortar|me machucar|morrer|acabar com a minha vida|tirar (a )?minha (propria )?vida)\b(?! (de|do|da)\b)/,
  /\bnao (quero|queria|aguento) (mais )?(viver|estar viv[oa]|existir)( mais)?(?= *([.,;!?]|$|e\b|mas\b|porque\b))/,
  // Spanish
  /(?<!\bno )\b(quiero|queria|voy a|ganas de|pienso en|he pensado en) (matarme|cortarme|hacerme dano|morir(me)?|suicidarme|quitarme la vida)\b(?! (de|del)\b)/,
  /\bno (quiero|queria) (seguir )?(vivir|viviendo|estar viv[oa]|existir)( mas)?(?= *([.,;!?]|$|y\b|pero\b|porque\b))/,
  // French
  /\b(je veux|envie de|je voudrais|je vais|je pense a) (mourir|me tuer|me suicider|me faire du mal|en finir)\b(?! (de|avec)\b)/,
  /\bje ne veux plus (vivre|etre en vie|exister|etre la)(?= *([.,;!?]|$|et\b|mais\b|parce\b))/,
  // German
  /\bich (will|mochte|wollte) (nicht mehr (leben|da sein)|sterben|mich umbringen|mir das leben nehmen)\b/,
];

/** Lowercase, straighten apostrophes, drop accents, collapse whitespace. */
function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc\u0060\u00b4]/g, "'")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function showsDistress(text: string): boolean {
  const t = normalize(text);
  return PATTERNS.some((p) => p.test(t));
}
