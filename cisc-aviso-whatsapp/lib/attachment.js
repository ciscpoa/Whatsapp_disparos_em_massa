import { optimizeImage } from './image.js';

const readAsDataURL = file => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(new Error('Não foi possível ler o arquivo.'));
  reader.readAsDataURL(file);
});

export function isPDFFile(file) {
  return file?.type === 'application/pdf' || /\.pdf$/i.test(file?.name || '');
}

export async function prepareAttachment(file) {
  if (!file) throw new Error('Selecione uma imagem ou um PDF.');
  if (file.size > 20 * 1024 * 1024) throw new Error('O arquivo precisa ter no máximo 20 MB.');
  if (isPDFFile(file)) {
    const beginning = await file.slice(0, 1024).text();
    if (!beginning.includes('%PDF-')) throw new Error('O arquivo não contém um PDF válido.');
    return {
      kind: 'pdf',
      name: file.name,
      type: 'application/pdf',
      dataUrl: await readAsDataURL(file),
      width: null,
      height: null,
      size: file.size
    };
  }
  const optimized = await optimizeImage(file);
  return { ...optimized, kind: 'image' };
}
