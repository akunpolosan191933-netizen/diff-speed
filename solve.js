export const FORMAT = 'makefun-diff/1';
export const CONTEXT = 3;

const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

export function tokenize(text, partMap = new Map(), uniqueParts = []) {
  const parts = text.split('\n');
  const numLines = parts.length - (parts[parts.length - 1] === '' ? 1 : 0);
  const ids = new Int32Array(numLines);
  for (let i = 0; i < numLines; i++) {
    const part = parts[i];
    const hasNL = i < parts.length - 1 ? 1 : 0;
    let partId = partMap.get(part);
    if (partId === undefined) {
      partId = uniqueParts.length;
      uniqueParts.push(part);
      partMap.set(part, partId);
    }
    ids[i] = partId * 2 + hasNL;
  }
  return ids;
}

function editRuns(aTokens, bTokens) {
  const n = aTokens.length;
  const m = bTokens.length;
  const maxEdit = n + m;
  const offset = maxEdit + 1;
  const vSize = 2 * maxEdit + 3;

  const V = new Int32Array(vSize);
  for (let i = 0; i < vSize; i++) V[i] = -2;

  const snapshots = [];

  let x = -1;
  let y = -1;
  while (x + 1 < n && y + 1 < m && aTokens[x + 1] === bTokens[y + 1]) {
    x++;
    y++;
  }
  V[offset + 0] = x;

  if (x >= n - 1 && y >= m - 1) {
    return [];
  }

  let finalD = -1;
  let finalK = 0;

  for (let d = 1; d <= maxEdit; d++) {
    const snap = new Int32Array(2 * (d - 1) + 1);
    snap.set(V.subarray(offset - (d - 1), offset + (d - 1) + 1));
    snapshots.push(snap);

    for (let k = -d; k <= d; k += 2) {
      const leftValid = k > -d;
      const rightValid = k < d;

      const xDel = leftValid && V[offset + k - 1] !== -2 ? V[offset + k - 1] + 1 : -2;
      const xIns = rightValid && V[offset + k + 1] !== -2 ? V[offset + k + 1] : -2;

      if (xDel === -2 && xIns === -2) {
        V[offset + k] = -2;
        continue;
      }

      let cx = xDel >= xIns ? xDel : xIns;
      let cy = cx - k;

      while (cx + 1 < n && cy + 1 < m && aTokens[cx + 1] === bTokens[cy + 1]) {
        cx++;
        cy++;
      }

      V[offset + k] = cx;

      if (cx >= n - 1 && cy >= m - 1) {
        finalD = d;
        finalK = k;
        break;
      }
    }
    if (finalD !== -1) break;
  }

  if (finalD === -1) {
    throw new Error('makefun-diff: the search ended without reaching both ends');
  }

  // Walk back from the end, inverting the forward search exactly. At each
  // depth the step into (curD, curK) was an edit from the (curD-1) V-array
  // followed by a snake. The edit is found by testing which candidate's
  // post-edit point, plus its snake, lands exactly on the recorded point.
  // (A blind backward scan of equal lines is WRONG here: an edit-consumed
  // line can coincidentally equal its counterpart and would be swallowed.)
  const runsRev = [];
  let curD = finalD;
  let curK = finalK;
  let cx = V[offset + curK];
  let cy = cx - curK;

  while (curD > 0) {
    const prevSnap = snapshots[curD - 1];
    const leftValid = curK > -curD;
    const rightValid = curK < curD;

    const xDel = leftValid && prevSnap[curK + curD - 2] !== -2 ? prevSnap[curK + curD - 2] + 1 : -2;
    const xIns = rightValid && prevSnap[curK + curD] !== -2 ? prevSnap[curK + curD] : -2;

    let sDel = -1;
    let sIns = -1;
    if (xDel !== -2) {
      const yDel = xDel - curK;
      sDel = 0;
      while (xDel + 1 + sDel < n && yDel + 1 + sDel < m && aTokens[xDel + 1 + sDel] === bTokens[yDel + 1 + sDel]) sDel++;
    }
    if (xIns !== -2) {
      const yIns = xIns - curK;
      sIns = 0;
      while (xIns + 1 + sIns < n && yIns + 1 + sIns < m && aTokens[xIns + 1 + sIns] === bTokens[yIns + 1 + sIns]) sIns++;
    }

    const delHits = xDel !== -2 && xDel + sDel === cx;
    const insHits = xIns !== -2 && xIns + sIns === cx;
    let takeDel;
    if (delHits || insHits) takeDel = delHits && (!insHits || xDel >= xIns);
    else takeDel = xDel !== -2 && (xIns === -2 || xDel >= xIns);

    if (takeDel) {
      if (sDel > 0) runsRev.push({ kind: KEEP, count: sDel });
      runsRev.push({ kind: DELETE, count: 1 });
      cx = xDel - 1;
      cy = xDel - curK;
      curK--;
    } else {
      if (sIns > 0) runsRev.push({ kind: KEEP, count: sIns });
      runsRev.push({ kind: INSERT, count: 1 });
      cx = xIns;
      cy = xIns - curK - 1;
      curK++;
    }
    curD--;
  }

  // The d=0 remainder is the initial snake: lines 0..cx are the common prefix.
  if (cx >= 0) runsRev.push({ kind: KEEP, count: cx + 1 });

  return runsRev.reverse();
}

export function diffPatch(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }

  const partMap = new Map();
  const uniqueParts = [];
  const a = tokenize(input.old, partMap, uniqueParts);
  const b = tokenize(input.new, partMap, uniqueParts);
  const n = a.length;
  const m = b.length;

  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });

  if (prefix < n - suffix || prefix < m - suffix) {
    const aMid = a.subarray(prefix, n - suffix);
    const bMid = b.subarray(prefix, m - suffix);
    runs.push(...editRuns(aMid, bMid));
  }
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) {
      h.push(c);
    } else {
      hunks.push([c]);
    }
  }

  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];

  const pushLine = (op, tokenId) => {
    const hasNL = tokenId & 1;
    const part = uniqueParts[tokenId >> 1];
    out.push(op);
    out.push(part);
    out.push(hasNL ? '\n' : '\n%\n');
  };

  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;

    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);

    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) pushLine(KEEP, a[at]);
      for (let i = 0; i < c.dels; i++) pushLine(DELETE, a[c.o + i]);
      for (let i = 0; i < c.ins; i++) pushLine(INSERT, b[c.p + i]);
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) pushLine(KEEP, a[at]);
  }
  return out.join('');
}

export function run(input) {
  return diffPatch(input);
}
