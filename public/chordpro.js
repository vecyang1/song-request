'use strict';

/* Minimal zero-dependency MIT ChordPro parser, transposer, and safe DOM renderer.
 * Supports ChordPro directives ({title}, {artist}, {key}, {capo}, {comment}),
 * inline [Chord]lyric markup, slash chords (G/B -> A/C#), sharp/flat preference,
 * and plain lyrics fallback. Renders via createElement/textContent only.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ChordPro = factory();
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  var SHARP_SCALE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  var FLAT_SCALE = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

  var NOTE_TO_SEMITONE = {
    C: 0, 'B#': 0,
    'C#': 1, Db: 1,
    D: 2,
    'D#': 3, Eb: 3,
    E: 4, Fb: 4,
    F: 5, 'E#': 5,
    'F#': 6, Gb: 6,
    G: 7,
    'G#': 8, Ab: 8,
    A: 9,
    'A#': 10, Bb: 10,
    B: 11, Cb: 11,
  };

  var FLAT_KEYS = {
    F: true, Bb: true, Eb: true, Ab: true, Db: true, Gb: true,
    Dm: true, Gm: true, Cm: true, Fm: true, Bbm: true, Ebm: true,
  };

  var CHORD_RE = /^([A-G][b#]?)(.*?)(?:\/([A-G][b#]?))?$/;
  var VALID_CHORD_RE = /^([A-G][b#]?)(maj|min|m|M|\+|aug|dim|sus|add)?(2|4|5|6|7|9|11|13)?(maj7|min7|m7|M7|m9|maj9|sus2|sus4|dim7|m7b5|7b5|7#5|7b9|7#9|add9|add11|6\/9|\(maj7\)|\(m7\))?(?:\/([A-G][b#]?))?$/;
  var DIRECTIVE_RE = /^\{\s*([a-zA-Z_]+)\s*(?::\s*(.*?))?\s*\}$/;
  var INLINE_CHORD_RE = /\[([^\]]+)\]/g;
  var PROG_TOKEN_RE = /(^|[\s\-–—|,()·/:])([A-G][b#]?(?:maj|min|m|M|\+|aug|dim|sus|add)?(?:2|4|5|6|7|9|11|13)?(?:maj7|min7|m7|M7|m9|maj9|sus2|sus4|dim7|m7b5|add9|add11|6\/9)?(?:\/[A-G][b#]?)?)(?=$|[\s\-–—|,()·:])/g;

  function mod12(n) {
    return ((n % 12) + 12) % 12;
  }

  function transposeNote(note, semitones, preferFlat) {
    if (!(note in NOTE_TO_SEMITONE)) return note;
    var idx = mod12(NOTE_TO_SEMITONE[note] + semitones);
    return (preferFlat ? FLAT_SCALE : SHARP_SCALE)[idx];
  }

  function transposeChord(chordStr, semitones, preferFlat) {
    if (!chordStr || !semitones) return chordStr;
    var raw = String(chordStr).trim();
    if (!VALID_CHORD_RE.test(raw)) return chordStr;
    var m = raw.match(CHORD_RE);
    if (!m) return chordStr;
    var rootNote = m[1];
    var middle = m[2] || '';
    var bass = m[3] || '';
    var useFlat = preferFlat;
    if (useFlat === undefined || useFlat === null) {
      useFlat = rootNote.indexOf('b') !== -1 || (bass && bass.indexOf('b') !== -1);
    }
    var newRoot = transposeNote(rootNote, semitones, useFlat);
    var newBass = bass ? '/' + transposeNote(bass, semitones, useFlat) : '';
    return newRoot + middle + newBass;
  }

  function transposeProgression(text, semitones, preferFlat) {
    if (!text || !semitones) return text || '';
    return String(text).replace(PROG_TOKEN_RE, function (full, lead, tok) {
      if (!VALID_CHORD_RE.test(tok)) return full;
      return lead + transposeChord(tok, semitones, preferFlat);
    });
  }

  function parse(source) {
    var meta = { title: '', artist: '', key: '', capo: '', tempo: '' };
    var lines = [];
    var rawLines = String(source || '').replace(/\r\n/g, '\n').split('\n');

    for (var i = 0; i < rawLines.length; i++) {
      var line = rawLines[i];
      var trimmed = line.trim();

      if (!trimmed) {
        lines.push({ type: 'blank' });
        continue;
      }

      var dirMatch = trimmed.match(DIRECTIVE_RE);
      if (dirMatch) {
        var key = dirMatch[1].toLowerCase();
        var val = (dirMatch[2] || '').trim();
        if (key === 't' || key === 'title') { meta.title = val; continue; }
        if (key === 'st' || key === 'subtitle' || key === 'artist') { meta.artist = val; continue; }
        if (key === 'key') { meta.key = val; continue; }
        if (key === 'capo') { meta.capo = val; continue; }
        if (key === 'tempo' || key === 'bpm') { meta.tempo = val; continue; }
        if (key === 'c' || key === 'comment' || key === 'ci') {
          lines.push({ type: 'section', text: val });
          continue;
        }
        if (key === 'soc' || key === 'start_of_chorus') {
          lines.push({ type: 'section', text: val || 'Chorus' });
          continue;
        }
        if (key === 'sov' || key === 'start_of_verse') {
          lines.push({ type: 'section', text: val || 'Verse' });
          continue;
        }
        if (key === 'eoc' || key === 'end_of_chorus' || key === 'eov' || key === 'end_of_verse') {
          continue;
        }
        continue;
      }

      // Section labels like [Verse 1] / [副歌] / 【主歌】 on their own line
      if (/^(\[[^\]A-G][^\]]*\]|\[(?:Intro|Verse|Chorus|Bridge|Outro|Pre-Chorus|Solo|Interlude)[^\]]*\]|【[^】]+】)$/i.test(trimmed)) {
        lines.push({ type: 'section', text: trimmed.replace(/^[\[\u3010]|[\]\u3011]$/g, '') });
        continue;
      }

      if (line.indexOf('[') === -1) {
        lines.push({ type: 'lyric', text: line });
        continue;
      }

      var segments = [];
      var lastIndex = 0;
      var match;
      INLINE_CHORD_RE.lastIndex = 0;
      var hasAnyChord = false;

      while ((match = INLINE_CHORD_RE.exec(line)) !== null) {
        if (match.index > lastIndex) {
          var pre = line.slice(lastIndex, match.index);
          if (segments.length === 0) {
            segments.push({ chord: '', text: pre });
          } else {
            segments[segments.length - 1].text += pre;
          }
        }
        segments.push({ chord: match[1].trim(), text: '' });
        hasAnyChord = true;
        lastIndex = INLINE_CHORD_RE.lastIndex;
      }

      if (lastIndex < line.length) {
        var tail = line.slice(lastIndex);
        if (segments.length === 0) {
          segments.push({ chord: '', text: tail });
        } else {
          segments[segments.length - 1].text += tail;
        }
      }

      if (!hasAnyChord) {
        lines.push({ type: 'lyric', text: line });
      } else {
        lines.push({ type: 'chorded', segments: segments });
      }
    }

    return { meta: meta, lines: lines };
  }

  function preferFlatForShift(baseKey, semitones) {
    if (!baseKey) return null;
    var m = String(baseKey).trim().match(/^([A-G][b#]?m?)/);
    if (!m) return null;
    var root = m[1].replace(/m$/, '');
    var minor = m[1].endsWith('m') ? 'm' : '';
    var shifted = transposeNote(root, semitones, false) + minor;
    if (FLAT_KEYS[shifted]) return true;
    var shiftedFlat = transposeNote(root, semitones, true) + minor;
    if (FLAT_KEYS[shiftedFlat]) return true;
    return false;
  }

  function renderToElement(container, source, opts) {
    var options = opts || {};
    var semitones = Number(options.semitones) || 0;
    var doc = container.ownerDocument;
    var parsed = parse(source);
    var preferFlat = preferFlatForShift(options.baseKey || parsed.meta.key, semitones);

    container.textContent = '';

    for (var i = 0; i < parsed.lines.length; i++) {
      var item = parsed.lines[i];
      if (item.type === 'blank') {
        var spacer = doc.createElement('div');
        spacer.className = 'cp-blank';
        container.appendChild(spacer);
        continue;
      }
      if (item.type === 'section') {
        var sec = doc.createElement('div');
        sec.className = 'cp-section';
        sec.textContent = item.text;
        container.appendChild(sec);
        continue;
      }
      if (item.type === 'lyric') {
        var pl = doc.createElement('div');
        pl.className = 'cp-line cp-lyric-only';
        pl.textContent = item.text;
        container.appendChild(pl);
        continue;
      }

      var row = doc.createElement('div');
      row.className = 'cp-line cp-chorded';
      for (var j = 0; j < item.segments.length; j++) {
        var seg = item.segments[j];
        var box = doc.createElement('span');
        box.className = 'cp-seg';

        var ch = doc.createElement('span');
        ch.className = 'cp-chord';
        ch.textContent = seg.chord ? transposeChord(seg.chord, semitones, preferFlat) : '\u00a0';
        box.appendChild(ch);

        var tx = doc.createElement('span');
        tx.className = 'cp-text';
        tx.textContent = seg.text || '\u00a0';
        box.appendChild(tx);

        row.appendChild(box);
      }
      container.appendChild(row);
    }

    return parsed;
  }

  return {
    parse: parse,
    transposeNote: transposeNote,
    transposeChord: transposeChord,
    transposeProgression: transposeProgression,
    renderToElement: renderToElement,
  };
});
