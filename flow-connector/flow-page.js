// This function is injected into the Flow tab. Keep its dependencies inside it.
export function lerFlow(acao, prompt) {
  const visivel = el => el.getClientRects().length > 0;
  const caixa = [...document.querySelectorAll('div[contenteditable="true"]')].filter(visivel).at(-1);
  const enviar = [...document.querySelectorAll('button')].find(el => visivel(el) && (
    /^(Iniciar geração|Start generation)$/i.test(el.getAttribute('aria-label') || '') || el.textContent.trim() === 'arrow_forward'
  ));
  const modo = [...document.querySelectorAll('button')].find(el => visivel(el) &&
    /^(Gatilho de configurações|Settings trigger)$/i.test(el.getAttribute('aria-label') || ''));
  const midias = [...document.querySelectorAll('video,img[src*="/asb/"]')].flatMap(el => {
    if (el.closest('flow-navigation-rail-thumbnail') || !visivel(el)) return [];
    if (el.tagName === 'IMG' && !/vídeo|video/i.test(el.alt)) return [];
    const src = el.currentSrc || el.src || el.querySelector('source')?.src;
    return src ? [{src, miniatura:el.tagName === 'IMG'}] : [];
  });
  const problema = [...document.querySelectorAll('[role="alert"],[data-sonner-toast]')].find(el => visivel(el) &&
    /crédito|credit|quota|unusual activity|atividade incomum|recusad|failed|falhou/i.test(el.textContent));
  if (acao === 'ler') return {midias, problema:problema?.textContent?.trim().slice(0,180), pronto:Boolean(caixa && enviar), modo:modo?.textContent || ''};
  if (!caixa || !enviar || !modo || !/video|vídeo|videocam/i.test(`${modo.textContent} ${modo.title}`)) {
    return {erro:'Abra um projeto do Flow e selecione o modo de vídeo antes de iniciar a fila.'};
  }
  if (/(?:^|\s)[x×]\s*[2-9](?:\s|$)|[2-9]\s*[x×](?:\s|$)/i.test(modo.textContent)) {
    return {erro:'Selecione uma saída por cena no Flow para continuar.'};
  }
  if (caixa.textContent.trim()) return {erro:'O campo de prompt já tem texto. Guarde o rascunho no Flow e tente novamente.'};
  caixa.focus();
  if (!document.execCommand('insertText', false, prompt) || !caixa.textContent.includes(prompt.slice(0,30))) {
    return {erro:'O Flow não aceitou o texto automaticamente. Nenhuma geração foi iniciada.'};
  }
  if (enviar.disabled || enviar.getAttribute('aria-disabled') === 'true') return {erro:'O botão de gerar do Flow está indisponível. Confira o projeto e os créditos.'};
  const antes = midias.map(m => m.src);
  enviar.click();
  return {antes};
}
