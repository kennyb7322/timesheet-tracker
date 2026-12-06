// Client-side photo preparation for proof of delivery: decode, shrink and re-encode as JPEG until the image is at most 400 KB
// (the server's limit for the decoded bytes, API 3.5). Nothing is uploaded from here; the caller sends the data URL with the delivery.
export const MAX_PHOTO_BYTES = 400 * 1024;
const TARGET = 380 * 1024; // headroom under the limit

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file is not a readable image. Try another photo.')); };
    img.src = url;
  });
}

const toBlob = (canvas, quality) => new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
const toDataUrl = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result));
  r.onerror = () => reject(new Error('Could not read the photo.'));
  r.readAsDataURL(blob);
});

// Returns { dataUrl, bytes, width, height }.
export async function preparePhoto(file, { maxSide = 1280 } = {}) {
  if (!file || !/^image\//.test(file.type || 'image/jpeg')) throw new Error('Choose an image file.');
  const img = await loadImage(file);
  let w = img.naturalWidth || img.width;
  let h = img.naturalHeight || img.height;
  if (!w || !h) throw new Error('That file is not a readable image. Try another photo.');
  let scale = Math.min(1, maxSide / Math.max(w, h));
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const cw = Math.max(16, Math.round(w * scale));
    const ch = Math.max(16, Math.round(h * scale));
    const canvas = document.createElement('canvas');
    canvas.width = cw; canvas.height = ch;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(img, 0, 0, cw, ch);
    for (const q of [0.85, 0.7, 0.55, 0.4]) {
      const blob = await toBlob(canvas, q);
      if (blob && blob.size <= TARGET) return { dataUrl: await toDataUrl(blob), bytes: blob.size, width: cw, height: ch };
    }
    scale *= 0.75;
  }
  throw new Error('That photo is too large to shrink. Try a different photo.');
}
