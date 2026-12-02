export const resultLimit = 512;
const indexedFiles = new WeakMap();
const ascii = /^[\x00-\x7f]*$/;
const lower = /\p{Ll}/u;
const upper = /\p{Lu}/u;

function indexText(value) {
  if (ascii.test(value)) return { value, folded: value.toLowerCase(), offsets: null };
  const characters = [...value];
  const parts = [];
  const offsets = [];
  for (const [position, char] of characters.entries()) {
    const folded = char.toLowerCase();
    parts.push(folded);
    for (let i = 0; i < folded.length; i++) offsets.push(position);
  }
  return { value, folded: parts.join(""), offsets, characters };
}

function wordStartBonus(target, index) {
  if (index === 0) return 8;
  const before = target.folded[index - 1];
  if (before === "/") return 7;
  if ("._- ".includes(before)) return 6;
  const original = target.offsets?.[index] ?? index;
  const previous = target.offsets?.[index - 1] ?? index - 1;
  const characters = target.characters ?? target.value;
  if (original !== previous && lower.test(characters[previous]) && upper.test(characters[original])) return 4;
  return 0;
}

function matchText(target, query) {
  const { folded } = target;
  let start = folded.indexOf(query.folded);
  if (start === 0) {
    return { start, span: query.folded.length, prefix: true,
      score: Math.round(100 * query.folded.length / folded.length) +
        Number(!target.offsets && target.value.startsWith(query.value)) };
  }
  if (start >= 0) {
    let bestStart = start;
    let bestScore = -1;
    while (start >= 0) {
      const score = wordStartBonus(target, start) +
        Number(!target.offsets && target.value.startsWith(query.value, start));
      if (score > bestScore) {
        bestScore = score;
        bestStart = start;
      }
      start = folded.indexOf(query.folded, start + 1);
    }
    return { start: bestStart, span: query.folded.length, score: bestScore };
  }
  if (query.quoted) return null;

  const { letters } = query;
  let best;
  let from = 0;
  while (from < folded.length) {
    let next = from;
    const positions = [];
    for (const letter of letters) {
      const index = folded.indexOf(letter, next);
      if (index < 0) return best;
      positions.push(index);
      next = index + letter.length;
    }
    // Tighten the match around the same endpoint before considering another start.
    for (let i = positions.length - 2; i >= 0; i--) {
      positions[i] = folded.lastIndexOf(letters[i], positions[i + 1] - letters[i].length);
    }
    const span = next - positions[0];
    let score = wordStartBonus(target, positions[0]) - (span - query.folded.length);
    for (let i = 1; i < positions.length; i++) {
      score += positions[i] === positions[i - 1] + letters[i - 1].length ? 6 : wordStartBonus(target, positions[i]);
    }
    if (!best || score > best.score || (score === best.score && span < best.span)) {
      best = { start: positions[0], positions, span, score };
    }
    from = positions[0] + letters[0].length;
  }
  return best;
}

function scoreFile(file, query, pathQuery) {
  let entry = indexedFiles.get(file);
  if (!entry) {
    entry = { name: indexText(file.name) };
    indexedFiles.set(file, entry);
  }
  if (!query.value.includes("/")) {
    const match = matchText(entry.name, query);
    if (match) {
      const rank = entry.name.folded === query.folded ? 4 : match.prefix ? 3 : 2;
      return { file, name: entry.name.folded, target: entry.name, nameStart: 0, rank, letters: query.letters, ...match };
    }
  }
  if (!file.folder || (query.quoted && !pathQuery.value.includes("/"))) return null;
  if (!entry.path) {
    entry.path = indexText(file.folder + "/" + file.name);
    entry.nameStart = entry.path.offsets ? [...file.folder].length + 1 : file.folder.length + 1;
  }
  const match = matchText(entry.path, pathQuery);
  if (!match) return null;
  return { file, name: entry.name.folded, target: entry.path, nameStart: entry.nameStart,
    rank: entry.path.folded === pathQuery.folded ? 4 : 1, letters: pathQuery.letters, ...match };
}

function compare(left, right) {
  return right.rank - left.rank || Number(Boolean(left.positions)) - Number(Boolean(right.positions)) ||
    Number(Boolean(right.prefix)) - Number(Boolean(left.prefix)) || right.score - left.score || left.span - right.span ||
    left.file.name.length - right.file.name.length || left.start - right.start ||
    left.file.folder.length - right.file.folder.length ||
    (left.name < right.name ? -1 : left.name > right.name ? 1 :
      left.file.path < right.file.path ? -1 : left.file.path > right.file.path ? 1 : 0);
}

function row(candidate) {
  const { file, start, positions, target, nameStart, letters } = candidate;
  let index = start;
  const hits = [];
  for (let i = 0; i < letters.length; i++) {
    const position = positions ? positions[i] : index;
    const hit = (target.offsets ? target.offsets[position] : position) - nameStart;
    if (hit >= 0 && hits.at(-1) !== hit) hits.push(hit);
    index += letters[i].length;
  }
  return { file, hits };
}

function prepareQuery(value, quoted) {
  const letters = [...value].map(letter => letter.toLowerCase());
  return { value, folded: letters.join(""), letters, quoted };
}

export function* matchFilenameBatches(files, input) {
  const text = input.trim();
  const value = text.replaceAll('"', "");
  if (!value) return [];
  const quoted = text.startsWith('"') && text.endsWith('"');
  const query = prepareQuery(value, quoted);
  const pathQuery = value.includes("\\") ? prepareQuery(value.replaceAll("\\", "/"), quoted) : query;
  const candidates = [];
  const count = files.length;
  let index = 0;
  while (index < count) {
    const deadline = Date.now() + 8;
    const worst = candidates.length === resultLimit ? candidates[resultLimit - 1] : null;
    const previousCount = candidates.length;
    let scanned = 0;
    do {
      const candidate = scoreFile(files[index++], query, pathQuery);
      if (candidate && (!worst || compare(candidate, worst) < 0)) candidates.push(candidate);
      scanned++;
    } while (index < count && scanned < 2048 && (scanned % 32 !== 0 || Date.now() < deadline));
    if (candidates.length > previousCount) {
      candidates.sort(compare);
      if (candidates.length > resultLimit) candidates.length = resultLimit;
    }
    if (index < count) yield;
  }
  return candidates.map(row);
}

export function matchingFiles(files, query) {
  const job = matchFilenameBatches(files, query);
  let step = job.next();
  while (!step.done) step = job.next();
  return step.value;
}
