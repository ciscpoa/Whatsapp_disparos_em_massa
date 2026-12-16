const readAsDataURL = file => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(new Error('Não foi possível ler a imagem.'));
  reader.readAsDataURL(file);
});

const loadBitmap = async file => {
  if ('createImageBitmap' in window) return createImageBitmap(file);
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error('O arquivo não contém uma imagem válida.'));
      image.src = url;
    });
    return image;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
};

export async function optimizeImage(file) {
  if (!file || !['image/png', 'image/jpeg'].includes(file.type)) {
    throw new Error('Selecione uma imagem PNG ou JPG.');
  }
  if (file.size > 20 * 1024 * 1024) throw new Error('A imagem original precisa ter no máximo 20 MB.');
  const bitmap = await loadBitmap(file);
  const originalWidth = bitmap.width;
  const originalHeight = bitmap.height;
  if (!originalWidth || !originalHeight) throw new Error('Não foi possível identificar as dimensões da imagem.');

  if (file.type === 'image/png' && file.size <= 3 * 1024 * 1024 && Math.max(originalWidth, originalHeight) <= 2200) {
    return {
      name: file.name, type: file.type, dataUrl: await readAsDataURL(file),
      width: originalWidth, height: originalHeight, size: file.size
    };
  }

  const scale = Math.min(1, 1800 / Math.max(originalWidth, originalHeight));
  const width = Math.max(1, Math.round(originalWidth * scale));
  const height = Math.max(1, Math.round(originalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { alpha: false });
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, width, height);
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close?.();

  let quality = 0.92;
  let dataUrl = canvas.toDataURL('image/jpeg', quality);
  while (dataUrl.length > 5_500_000 && quality > 0.72) {
    quality -= 0.08;
    dataUrl = canvas.toDataURL('image/jpeg', quality);
  }
  if (dataUrl.length > 6_000_000) throw new Error('A imagem continua muito grande. Exporte uma versão menor no painel.');
  return {
    name: file.name.replace(/\.[^.]+$/, '') + '-otimizada.jpg',
    type: 'image/jpeg', dataUrl, width, height,
    size: Math.round((dataUrl.length - dataUrl.indexOf(',') - 1) * 3 / 4)
  };
}
