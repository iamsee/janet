const IRREGULAR_MAP: Record<string, string> = {
  am: 'be',
  is: 'be',
  are: 'be',
  was: 'be',
  were: 'be',
  been: 'be',
  being: 'be',
  has: 'have',
  had: 'have',
  having: 'have',
  does: 'do',
  did: 'do',
  done: 'do',
  doing: 'do',
  goes: 'go',
  went: 'go',
  gone: 'go',
  said: 'say',
  says: 'say',
  made: 'make',
  makes: 'make',
  came: 'come',
  comes: 'come',
  took: 'take',
  taken: 'take',
  saw: 'see',
  seen: 'see',
  knew: 'know',
  known: 'know',
  got: 'get',
  gotten: 'get',
  gave: 'give',
  given: 'give',
  found: 'find',
  thought: 'think',
  told: 'tell',
  became: 'become',
  left: 'leave',
  felt: 'feel',
  brought: 'bring',
  began: 'begin',
  begun: 'begin',
  kept: 'keep',
  held: 'hold',
  wrote: 'write',
  written: 'write',
  stood: 'stand',
  heard: 'hear',
  meant: 'mean',
  met: 'meet',
  ran: 'run',
  paid: 'pay',
  sat: 'sit',
  spoke: 'speak',
  spoken: 'speak',
  led: 'lead',
  grew: 'grow',
  grown: 'grow',
  lost: 'lose',
  fell: 'fall',
  fallen: 'fall',
  sent: 'send',
  built: 'build',
  understood: 'understand',
  drew: 'draw',
  drawn: 'draw',
  broke: 'break',
  broken: 'break',
  spent: 'spend',
  rose: 'rise',
  risen: 'rise',
  drove: 'drive',
  driven: 'drive',
  bought: 'buy',
  wore: 'wear',
  worn: 'wear',
  chose: 'choose',
  chosen: 'choose',
  sought: 'seek',
  taught: 'teach',
  caught: 'catch',
  fought: 'fight',
  children: 'child',
  men: 'man',
  women: 'woman',
  people: 'person',
  teeth: 'tooth',
  feet: 'foot',
  mice: 'mouse',
  geese: 'goose',
  better: 'good',
  best: 'good',
  worse: 'bad',
  worst: 'bad',
  more: 'much',
  most: 'much',
  less: 'little',
  least: 'little',
  bigger: 'big',
  biggest: 'big',
};

export function cleanWordToken(raw: string): string {
  return raw
    .trim()
    .replace(/^[^A-Za-z]+|[^A-Za-z']+$/g, '')
    .replace(/'s$/i, '')
    .replace(/(n't|'re|'ve|'ll|'d|'m)$/i, '')
    .replace(/^'+|'+$/g, '')
    .toLowerCase();
}

export function generateLemmaCandidates(word: string): string[] {
  const w = word.toLowerCase();
  const candidates: string[] = [w];
  const push = (c: string) => {
    if (c && c.length >= 2 && !candidates.includes(c)) candidates.push(c);
  };

  if (IRREGULAR_MAP[w]) push(IRREGULAR_MAP[w]);

  // Plurals / 3rd-person singular
  if (w.endsWith('ies') && w.length > 4) push(w.slice(0, -3) + 'y');
  if (w.endsWith('ves') && w.length > 4) {
    push(w.slice(0, -3) + 'f');
    push(w.slice(0, -3) + 'fe');
  }
  if (w.endsWith('es') && w.length > 3) {
    push(w.slice(0, -2));
    push(w.slice(0, -1));
  }
  if (w.endsWith('s') && !w.endsWith('ss') && w.length > 2) {
    push(w.slice(0, -1));
  }

  // Past tense / past participle
  if (w.endsWith('cked') && w.length > 5) push(w.slice(0, -3));
  if (w.endsWith('ied') && w.length > 4) push(w.slice(0, -3) + 'y');
  if (w.endsWith('ed') && w.length > 3) {
    push(w.slice(0, -2));
    push(w.slice(0, -1));
    if (w.length > 4 && w[w.length - 3] === w[w.length - 4]) {
      push(w.slice(0, -3));
    }
  }

  // Gerund / present participle
  if (w.endsWith('cking') && w.length > 6) push(w.slice(0, -4));
  if (w.endsWith('ing') && w.length > 4) {
    const stem = w.slice(0, -3);
    push(stem);
    push(stem + 'e');
    if (stem.endsWith('y')) push(stem.slice(0, -1) + 'ie');
    if (stem.length >= 2 && stem[stem.length - 1] === stem[stem.length - 2]) {
      push(stem.slice(0, -1));
    }
  }

  // Comparatives / superlatives / adverbs
  if (w.endsWith('ier') && w.length > 4) push(w.slice(0, -3) + 'y');
  if (w.endsWith('iest') && w.length > 5) push(w.slice(0, -4) + 'y');
  if (w.endsWith('er') && w.length > 3) {
    push(w.slice(0, -2));
    push(w.slice(0, -1));
    if (w.length > 4 && w[w.length - 3] === w[w.length - 4]) push(w.slice(0, -3));
  }
  if (w.endsWith('est') && w.length > 4) {
    push(w.slice(0, -3));
    push(w.slice(0, -2));
  }
  if (w.endsWith('ily') && w.length > 4) push(w.slice(0, -3) + 'y');
  if (w.endsWith('ly') && w.length > 4) {
    push(w.slice(0, -2));
    push(w.slice(0, -2) + 'le');
  }

  return candidates;
}
