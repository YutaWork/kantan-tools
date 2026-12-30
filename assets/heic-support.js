/* HEIC（iPhoneの写真）の読み取りを助ける共通部品（Kantan Lab 自前のコード）
   役割: 画像ファイルを受け取り、ブラウザ標準で開ける場合はそのまま返し、
   開けないHEICのときだけ読み取り部品（libheif）を後から読み込んで開く。
   libheif 本体は別ファイル assets/libheif/libheif-bundle.js（LGPL-3.0）に
   無改変で置いてあり、このファイルとは混ぜていない（NOTICE.txt 参照）。
   ページ表示時には何も読み込まない。HEICが選ばれて標準で開けなかった
   ときにだけ部品を読み込む。画像は外部へ送らない。 */
(function () {
  'use strict';

  var libPromise = null;

  function libUrl() {
    var s = document.currentScript;
    if (s && s.src) return new URL('libheif/libheif-bundle.js', s.src).href;
    return '../../assets/libheif/libheif-bundle.js';
  }

  function isHeicFile(file) {
    var t = (file && file.type ? String(file.type) : '').toLowerCase();
    if (t === 'image/heic' || t === 'image/heif' ||
        t === 'image/heic-sequence' || t === 'image/heif-sequence') return true;
    return /\.(heic|heif)$/i.test(file && file.name ? file.name : '');
  }

  /* 読み取り部品（libheif）を一度だけ後から読み込む */
  function loadLibheif() {
    if (libPromise) return libPromise;
    libPromise = new Promise(function (resolve, reject) {
      var tag = document.createElement('script');
      tag.src = libUrl();
      tag.async = true;
      tag.onload = function () {
        var g = window.libheif;
        if (!g) { reject(new Error('libheif not found')); return; }
        if (typeof g === 'function') {
          var r;
          try { r = g(); } catch (e) { reject(e); return; }
          Promise.resolve(r).then(function (mod) {
            if (mod && mod.HeifDecoder) resolve(mod);
            else if (g.HeifDecoder) resolve(g);
            else reject(new Error('libheif API not found'));
          }, reject);
        } else if (g.HeifDecoder) {
          resolve(g);
        } else {
          reject(new Error('libheif API not found'));
        }
      };
      tag.onerror = function () { reject(new Error('libheif load failed')); };
      document.head.appendChild(tag);
    });
    return libPromise;
  }

  /* ---- HEICファイルの中の「向き」の情報を読む ----
     回転の指定（irot）がある場合は読み取り部品が読み取り時に反映するため、
     ここでは「irot があるか」と「記録情報（Exif）の向き」を調べるだけにする。
     irot が無いファイルだけ、Exif の向きを後段で反映する（二重回転の防止）。 */
  function boxType(dv, off) {
    return String.fromCharCode(dv.getUint8(off), dv.getUint8(off + 1), dv.getUint8(off + 2), dv.getUint8(off + 3));
  }
  function readBoxes(dv, start, end) {
    var out = [], off = start;
    while (off + 8 <= end) {
      var size = dv.getUint32(off), hdr = 8;
      if (size === 1) { size = dv.getUint32(off + 8) * 4294967296 + dv.getUint32(off + 12); hdr = 16; }
      else if (size === 0) { size = end - off; }
      if (size < hdr || off + size > end) break;
      out.push({ off: off, size: size, type: boxType(dv, off + 4), hdr: hdr });
      off += size;
    }
    return out;
  }
  function findBox(dv, start, end, type) {
    var bs = readBoxes(dv, start, end);
    for (var i = 0; i < bs.length; i++) if (bs[i].type === type) return bs[i];
    return null;
  }
  function parseTiffOrientation(dv, tiff) {
    try {
      if (tiff + 8 > dv.byteLength) return 0;
      var b0 = dv.getUint8(tiff), b1 = dv.getUint8(tiff + 1);
      var little = (b0 === 0x49 && b1 === 0x49);
      var big = (b0 === 0x4D && b1 === 0x4D);
      if (!little && !big) return 0;
      if (dv.getUint16(tiff + 2, little) !== 42) return 0;
      var ifd = tiff + dv.getUint32(tiff + 4, little);
      if (ifd + 2 > dv.byteLength) return 0;
      var count = dv.getUint16(ifd, little);
      if (count < 1 || count > 128) return 0;
      for (var i = 0; i < count; i++) {
        var e = ifd + 2 + i * 12;
        if (e + 12 > dv.byteLength) return 0;
        if (dv.getUint16(e, little) === 0x0112 && dv.getUint16(e + 2, little) === 3 && dv.getUint32(e + 4, little) >= 1) {
          var v = dv.getUint16(e + 8, little);
          return (v >= 1 && v <= 8) ? v : 0;
        }
      }
    } catch (err) { /* 読めない場合は向き不明として扱う */ }
    return 0;
  }
  function parseIloc(dv, box) {
    var map = {};
    try {
      var p = box.off + box.hdr;
      var ver = dv.getUint8(p); p += 4; /* 版と旗 */
      var s1 = dv.getUint8(p); p += 1;
      var offsetSize = s1 >> 4, lengthSize = s1 & 15;
      var s2 = dv.getUint8(p); p += 1;
      var baseSize = s2 >> 4, indexSize = (ver === 1 || ver === 2) ? (s2 & 15) : 0;
      var itemCount;
      if (ver === 2) { itemCount = dv.getUint32(p); p += 4; } else { itemCount = dv.getUint16(p); p += 2; }
      var readN = function (n) { var v = 0; for (var i = 0; i < n; i++) { v = v * 256 + dv.getUint8(p); p += 1; } return v; };
      for (var k = 0; k < itemCount; k++) {
        var id;
        if (ver === 2) { id = dv.getUint32(p); p += 4; } else { id = dv.getUint16(p); p += 2; }
        var cm = 0;
        if (ver === 1 || ver === 2) { cm = dv.getUint16(p) & 15; p += 2; }
        p += 2; /* data_reference_index */
        var base = readN(baseSize);
        var extCount = dv.getUint16(p); p += 2;
        var first = null;
        for (var j = 0; j < extCount; j++) {
          if ((ver === 1 || ver === 2) && indexSize > 0) p += indexSize;
          var eo = readN(offsetSize);
          var el = readN(lengthSize);
          if (j === 0) first = { offset: base + eo, length: el };
        }
        if (cm === 0 && first && extCount === 1) map[id] = first;
      }
    } catch (err) { return {}; }
    return map;
  }
  function parseHeicInfo(buf) {
    var info = { exifOrientation: 0, hasIrot: false };
    try {
      var dv = new DataView(buf);
      var meta = findBox(dv, 0, dv.byteLength, 'meta');
      if (!meta) return info;
      var mStart = meta.off + meta.hdr + 4, mEnd = meta.off + meta.size;
      /* 主画像の番号 */
      var primaryId = 0;
      var pitm = findBox(dv, mStart, mEnd, 'pitm');
      if (pitm) {
        var pv = dv.getUint8(pitm.off + pitm.hdr);
        primaryId = (pv === 0) ? dv.getUint16(pitm.off + pitm.hdr + 4) : dv.getUint32(pitm.off + pitm.hdr + 4);
      }
      /* Exif の向き */
      var iinf = findBox(dv, mStart, mEnd, 'iinf');
      var iloc = findBox(dv, mStart, mEnd, 'iloc');
      if (iinf && iloc) {
        var iv = dv.getUint8(iinf.off + iinf.hdr);
        var cntSize = (iv === 0) ? 2 : 4;
        var entries = readBoxes(dv, iinf.off + iinf.hdr + 4 + cntSize, iinf.off + iinf.size);
        var locs = parseIloc(dv, iloc);
        for (var i = 0; i < entries.length; i++) {
          var infe = entries[i];
          if (infe.type !== 'infe') continue;
          var fv = dv.getUint8(infe.off + infe.hdr);
          if (fv < 2) continue;
          var itemId = dv.getUint16(infe.off + infe.hdr + 4);
          var itemType = boxType(dv, infe.off + infe.hdr + 8);
          if (itemType === 'Exif' && locs[itemId]) {
            var exOff = locs[itemId].offset;
            var tiffRel = dv.getUint32(exOff);
            info.exifOrientation = parseTiffOrientation(dv, exOff + 4 + tiffRel);
          }
        }
      }
      /* irot（回転の指定）が主画像に付いているか */
      var iprp = findBox(dv, mStart, mEnd, 'iprp');
      if (iprp && primaryId) {
        var pStart = iprp.off + iprp.hdr, pEnd = iprp.off + iprp.size;
        var ipco = findBox(dv, pStart, pEnd, 'ipco');
        var ipma = findBox(dv, pStart, pEnd, 'ipma');
        if (ipco && ipma) {
          var props = readBoxes(dv, ipco.off + ipco.hdr, ipco.off + ipco.size);
          var types = [''];
          for (var a = 0; a < props.length; a++) types.push(props[a].type);
          var mv = dv.getUint8(ipma.off + ipma.hdr);
          var flags = (dv.getUint8(ipma.off + ipma.hdr + 1) << 16) | (dv.getUint8(ipma.off + ipma.hdr + 2) << 8) | dv.getUint8(ipma.off + ipma.hdr + 3);
          var idxBytes = (flags & 1) ? 2 : 1;
          var q = ipma.off + ipma.hdr + 4;
          var entryCount = dv.getUint32(q); q += 4;
          for (var e = 0; e < entryCount; e++) {
            var iid;
            if (mv === 0) { iid = dv.getUint16(q); q += 2; } else { iid = dv.getUint32(q); q += 4; }
            var ac = dv.getUint8(q); q += 1;
            for (var m = 0; m < ac; m++) {
              var idx;
              if (idxBytes === 1) { idx = dv.getUint8(q) & 0x7F; q += 1; }
              else { idx = dv.getUint16(q) & 0x7FFF; q += 2; }
              if (iid === primaryId && types[idx] === 'irot') info.hasIrot = true;
            }
          }
        }
      }
    } catch (err) { /* 読めない場合は向き不明として扱う */ }
    if (!info.exifOrientation) {
      /* 予備: ファイル全体からExifの先頭を探して向きを読む */
      var bytes = new Uint8Array(buf);
      for (var i = 0; i + 4 < bytes.length && !info.exifOrientation; i++) {
        if ((bytes[i] === 0x49 && bytes[i + 1] === 0x49 && bytes[i + 2] === 0x2A && bytes[i + 3] === 0) ||
            (bytes[i] === 0x4D && bytes[i + 1] === 0x4D && bytes[i + 2] === 0 && bytes[i + 3] === 0x2A)) {
          info.exifOrientation = parseTiffOrientation(new DataView(buf), i);
        }
      }
    }
    return info;
  }

  /* Exif の向き（2〜8）を描画面へ反映する */
  function orientCanvas(src, o) {
    var w = src.width, h = src.height;
    var swap = o >= 5 && o <= 8;
    var c = document.createElement('canvas');
    c.width = swap ? h : w;
    c.height = swap ? w : h;
    var ctx = c.getContext('2d');
    switch (o) {
      case 2: ctx.transform(-1, 0, 0, 1, w, 0); break;
      case 3: ctx.transform(-1, 0, 0, -1, w, h); break;
      case 4: ctx.transform(1, 0, 0, -1, 0, h); break;
      case 5: ctx.transform(0, 1, 1, 0, 0, 0); break;
      case 6: ctx.transform(0, 1, -1, 0, h, 0); break;
      case 7: ctx.transform(0, -1, -1, 0, h, w); break;
      case 8: ctx.transform(0, -1, 1, 0, 0, w); break;
      default: return src;
    }
    ctx.drawImage(src, 0, 0);
    return c;
  }

  /* HEICを読み取り部品で開き、描画面（canvas）で返す。1枚分だけを展開する */
  function decodeHeic(file) {
    return file.arrayBuffer().then(function (buf) {
      var info = parseHeicInfo(buf);
      return loadLibheif().then(function (api) {
        return new Promise(function (resolve, reject) {
          try {
            var decoder = new api.HeifDecoder();
            var images = decoder.decode(new Uint8Array(buf));
            if (!images || !images.length) { reject(new Error('no image in heic')); return; }
            var img = images[0];
            for (var i = 0; i < images.length; i++) {
              if (images[i].is_primary && images[i].is_primary()) { img = images[i]; break; }
            }
            var w = img.get_width(), h = img.get_height();
            var canvas = document.createElement('canvas');
            canvas.width = w; canvas.height = h;
            var ctx = canvas.getContext('2d');
            var imageData = ctx.createImageData(w, h);
            img.display(imageData, function (displayed) {
              try {
                for (var j = 0; j < images.length; j++) { if (images[j].free) images[j].free(); }
                if (decoder.free) decoder.free();
              } catch (e) { /* 解放の失敗は無視する */ }
              if (!displayed) { reject(new Error('heic display failed')); return; }
              ctx.putImageData(imageData, 0, 0);
              var out = (!info.hasIrot && info.exifOrientation >= 2 && info.exifOrientation <= 8)
                ? orientCanvas(canvas, info.exifOrientation) : canvas;
              resolve(out);
            });
          } catch (e) { reject(e); }
        });
      });
    });
  }

  function heicError(e) {
    var err = (e instanceof Error) ? e : new Error(String(e));
    err.klHeic = true;
    return err;
  }

  /* 既存の loadImageFile と同じ形（{img, url}）で返す。
     標準で開ける画像は従来どおり Image で開く（Safari は HEIC も標準で開くため、
     その場合は読み取り部品を読み込まない）。標準で開けず、HEIC らしい場合だけ
     読み取り部品で開く。返す canvas には naturalWidth / naturalHeight を持たせる。 */
  window.KLLoadImage = function (file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () { resolve({ img: img, url: url }); };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        if (!isHeicFile(file)) {
          var err = new Error('native decode failed');
          err.klHeic = false;
          reject(err);
          return;
        }
        decodeHeic(file).then(function (canvas) {
          try {
            Object.defineProperty(canvas, 'naturalWidth', { value: canvas.width, configurable: true });
            Object.defineProperty(canvas, 'naturalHeight', { value: canvas.height, configurable: true });
          } catch (e) {
            canvas.naturalWidth = canvas.width;
            canvas.naturalHeight = canvas.height;
          }
          resolve({ img: canvas, url: '' });
        }, function (e) { reject(heicError(e)); });
      };
      img.src = url;
    });
  };

  window.KLIsHeic = isHeicFile;
})();
