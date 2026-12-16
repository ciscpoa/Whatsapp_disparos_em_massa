export const BUILT_IN_VARIABLE_NAMES = ['nome', 'primeiro_nome', 'saudacao', 'vigencia', 'data_de_hoje'];

export function firstName(value) {
  const name = String(value || '').trim();
  if (!name || /^sem nome$/i.test(name)) return 'colega';
  return name.split(/\s+/)[0];
}

export function greetingForHour(hour) {
  if (hour >= 5 && hour < 12) return 'Bom dia';
  if (hour >= 12 && hour < 18) return 'Boa tarde';
  return 'Boa noite';
}

export function formatDateBR(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  return `${String(date.getDate()).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}/${date.getFullYear()}`;
}

export function vigenciaForDate(value = new Date()) {
  const start = value instanceof Date ? value : new Date(value);
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 2);
  return `${formatDateBR(start)} até ${formatDateBR(end)}`;
}

export function normalizeVariableName(value) {
  return String(value || '')
    .replace(/^\s*{{\s*|\s*}}\s*$/g, '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .trim().toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_{2,}/g, '_');
}

export function renderTemplate(template, contact = {}, now = new Date(), customVariables = []) {
  const replacements = {
    nome: String(contact.name || '').trim() || 'colega',
    primeiro_nome: firstName(contact.name),
    saudacao: greetingForHour(now.getHours()),
    vigencia: vigenciaForDate(now),
    data_de_hoje: formatDateBR(now)
  };
  customVariables.forEach(variable => {
    const name = normalizeVariableName(variable?.name);
    if (name && !BUILT_IN_VARIABLE_NAMES.includes(name)) replacements[name] = String(variable.value ?? '');
  });
  return String(template || '').replace(/{{\s*([^{}]+?)\s*}}/g, (match, key) => {
    const name = normalizeVariableName(key);
    return Object.prototype.hasOwnProperty.call(replacements, name) ? replacements[name] : match;
  });
}

export function unknownTemplateVariables(template, customVariables = []) {
  const customNames = new Set(customVariables.map(variable => normalizeVariableName(variable?.name)));
  const knownNames = new Set([...BUILT_IN_VARIABLE_NAMES, ...customNames]);
  const unknown = new Set();
  String(template || '').replace(/{{\s*([^{}]+?)\s*}}/g, (_, key) => {
    const name = normalizeVariableName(key);
    if (name && !knownNames.has(name)) unknown.add(name);
    return '';
  });
  return [...unknown];
}

export function createDefaultTemplates() {
  return [
    {
      id: 'template-cisc-pdf',
      name: 'Aviso de calor — PDF CISC',
      body: `{{saudacao}}, {{primeiro_nome}}! Segue o aviso de calor.\n\n*CISC–POA | Aviso de calor*\n_Vigência: {{vigencia}}_\n\nConfira no arquivo em anexo a vigência e as orientações para a rede municipal de saúde.\n\nPainel completo:\nhttps://ciscpoa.github.io/Painel_Sensacao_Termica_POA/\n\nEm caso de dúvidas, procure a coordenação da sua unidade ou a equipe CISC-POA.\nWhatsapp CISC-POA: +55 51 3289-2418.`,
      builtIn: true
    },
    {
      id: 'template-cisc-padrao',
      name: 'Aviso de calor — imagem CISC',
      body: `*CISC–POA | Aviso de calor*\n\nConfira na imagem a vigência e as orientações para a rede municipal de saúde.\n\nFonte e protocolo completo:\nhttps://ciscpoa.github.io/protocolo_de_calor_Porto_Alegre/\n\nEm caso de dúvidas, procure a coordenação da sua unidade.\n\nPara deixar de receber os avisos, responda SAIR.`,
      builtIn: true
    },
    {
      id: 'template-saudacao-personalizada',
      name: 'Saudação personalizada + imagem',
      body: `{{saudacao}}, {{primeiro_nome}}! Tudo bem?\n\n*CISC–POA | Aviso de calor*\n\nConfira na imagem a vigência e as orientações para a rede municipal de saúde.\n\nFonte e protocolo completo:\nhttps://ciscpoa.github.io/protocolo_de_calor_Porto_Alegre/\n\nEm caso de dúvidas, procure a coordenação da sua unidade.\n\nPara deixar de receber os avisos, responda SAIR.`,
      builtIn: true
    }
  ];
}
