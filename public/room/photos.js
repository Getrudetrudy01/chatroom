/** Getting a photo ready to send: checked, and shrunk in the browser. */

// The server accepts data URLs up to this many characters (about 1.5 MB of image).
export const MAX_IMAGE_LENGTH = 2_000_000;
const MAX_IMAGE_SIDE = 1600;

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Could not read that file.'));
    reader.readAsDataURL(file);
  });
}

/**
 * Shrinks a photo so it's quick to send, as a data URL. Small GIFs stay as
 * they are to keep their animation. Throws with a message people can read.
 */
export async function prepareImage(file) {
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) throw new Error('Choose a PNG, JPEG, WebP or GIF image.');
  if (file.type === 'image/gif') {
    const url = await readAsDataUrl(file);
    if (url.length > MAX_IMAGE_LENGTH) throw new Error('That GIF is too big. Keep it under about 1.4 MB.');
    return url;
  }
  const bitmap = await createImageBitmap(file);
  let scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
  for (let attempt = 0; attempt < 6; attempt++) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    let url = canvas.toDataURL('image/webp', 0.82);
    if (!url.startsWith('data:image/webp')) {
      // No WebP encoder (older Safari): JPEG on white, since JPEG has no transparency.
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      url = canvas.toDataURL('image/jpeg', 0.82);
    }
    if (url.length <= MAX_IMAGE_LENGTH) return url;
    scale *= 0.75;
  }
  throw new Error('That image is too large to share.');
}
