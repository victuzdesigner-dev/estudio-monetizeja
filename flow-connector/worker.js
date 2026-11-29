import { lerFlow } from './flow-page.js';

const portal = 'https://estudio-monetizeja.netlify.app';
const projetoValido = /^https:\/\/flow\.google\.com\/(?:[^/?#]+\/)*project\/[\w-]+\/?(?:[?#].*)?$/;
const esperar = ms => new Promise(resolve => setTimeout(resolve, ms));
let executando = false;

chrome.runtime.onConnect.addListener(porta => {
  if (porta.name !== 'monetizeja-flow' || porta.sender?.frameId !== 0 || !porta.sender?.url ||
      new URL(porta.sender.url).origin !== portal) { porta.disconnect(); return; }
  let recebida = false;
  const controle = new AbortController();
  porta.onDisconnect.addListener(() => controle.abort());
  const enviar = dados => { if (!controle.signal.aborted) porta.postMessage(dados); };
  porta.onMessage.addListener(async msg => {
    if (recebida) return;
    recebida = true;
    if (msg?.tipo === 'verificar') {
      enviar({tipo:'pronto'});
      return;
    }
    if (msg?.tipo !== 'gerar' || !Array.isArray(msg.cenas) || msg.cenas.length < 1 || msg.cenas.length > 10 ||
        !msg.cenas.every(c => typeof c === 'string' && c.trim() && c.length <= 5000)) {
      enviar({tipo:'erro', texto:'Fila de cenas inválida.'});
      return;
    }
    if (executando) { enviar({tipo:'erro',texto:'Já existe uma geração aberta no conector.'}); return; }
    executando = true;
    const conexao = setInterval(() => enviar({tipo:'pulso'}), 15000);
    try {
      const abas = (await chrome.tabs.query({url:'https://flow.google.com/*'})).filter(a => projetoValido.test(a.url || ''));
      if (abas.length !== 1) throw Error('Deixe aberto exatamente um projeto do Flow e entre na sua conta Google.');
      const {id, url} = abas[0];
      const projeto = url.split(/[?#]/)[0].replace(/\/$/,'');
      await chrome.tabs.update(id,{active:true});
      for (const [indice,prompt] of msg.cenas.entries()) {
        controle.signal.throwIfAborted();
        if (indice) await chrome.tabs.update(id,{url:projeto});
        enviar({tipo:'progresso',indice,texto:`Preparando cena ${indice + 1} de ${msg.cenas.length}…`});
        await aguardar(30000, controle.signal, async () => {
          const estado = await ler(id,projeto,'ler').catch(() => null);
          return estado?.pronto ? estado : null;
        }, 'O editor do Flow não respondeu. Veja se o projeto está aberto e conectado.');
        controle.signal.throwIfAborted();
        const inicio = await ler(id,projeto,'enviar',prompt.trim());
        if (inicio.erro) throw Error(inicio.erro);
        const anteriores = new Set(inicio.antes.map(identidade));
        enviar({tipo:'progresso',indice,texto:`O Flow está gerando a cena ${indice + 1}…`});
        const blob = await aguardar(900000,controle.signal,async () => {
          const estado = await ler(id,projeto,'ler');
          if (estado.problema) throw Error('O Flow interrompeu a fila: ' + estado.problema);
          const novos = estado.midias.filter(m => !anteriores.has(identidade(m.src)));
          for (const midia of novos) {
            const arquivo = await obterVideo(midia,controle.signal);
            if (arquivo) return arquivo;
          }
          return null;
        }, 'O Flow ainda não devolveu um vídeo. Confira a cena no projeto antes de tentar novamente.');
        enviar({tipo:'inicio-arquivo',indice,bytes:blob.size,mime:blob.type});
        for (let offset = 0; offset < blob.size; offset += 192 * 1024) {
          controle.signal.throwIfAborted();
          const bytes = new Uint8Array(await blob.slice(offset,offset + 192 * 1024).arrayBuffer());
          let dados = '';
          for (let start = 0; start < bytes.length; start += 8192) dados += String.fromCharCode(...bytes.subarray(start,start+8192));
          enviar({tipo:'parte-arquivo',indice,dados:btoa(dados)});
        }
        enviar({tipo:'fim-arquivo',indice});
      }
      if (Number.isInteger(porta.sender?.tab?.id)) await chrome.tabs.update(porta.sender.tab.id,{active:true}).catch(() => {});
      enviar({tipo:'concluido'});
    } catch (erro) {
      enviar({tipo:'erro',texto:erro.message || 'Não foi possível continuar a geração.'});
    } finally {
      clearInterval(conexao);
      executando = false;
    }
  });
});

function identidade(src) {
  return src.replace(/=[^=/?#]+(?=[?#]|$)/,'').split(/[?#]/)[0];
}

async function ler(tabId, projeto, acao, prompt = '') {
  const aba = await chrome.tabs.get(tabId);
  const base = aba.url?.split(/[?#]/)[0].replace(/\/$/,'');
  if (base !== projeto && !base?.startsWith(projeto + '/')) throw Error('A aba saiu do projeto do Flow.');
  const [retorno] = await chrome.scripting.executeScript({target:{tabId},func:lerFlow,args:[acao,prompt]});
  return retorno.result;
}

async function aguardar(prazo, signal, consultar, mensagem) {
  const fim = Date.now() + prazo;
  while (Date.now() < fim) {
    signal.throwIfAborted();
    const resultado = await consultar();
    if (resultado) return resultado;
    await esperar(2500);
  }
  throw Error(mensagem);
}

async function obterVideo(midia, signal) {
  let url;
  try { url = new URL(midia.miniatura ? identidade(midia.src) + '=m22' : midia.src); }
  catch { return null; }
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.googleusercontent.com') || url.username || url.password || url.port) return null;
  const resposta = await fetch(url,{credentials:'include',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(20000)])}).catch(() => null);
  const tipo = resposta?.headers.get('content-type')?.split(';')[0];
  const maximo = 80 * 1024 * 1024;
  if (!resposta?.ok || !['video/mp4','video/webm'].includes(tipo) || Number(resposta.headers.get('content-length')) > maximo) return null;
  const leitor = resposta.body.getReader();
  const buffers = [];
  let tamanho = 0;
  try {
    while (true) {
      const {value,done} = await leitor.read();
      if (done) break;
      tamanho += value.byteLength;
      if (tamanho > maximo) throw Error('O vídeo é grande demais para transferir ao portal.');
      buffers.push(value);
    }
  } finally { await leitor.cancel().catch(() => {}); }
  return tamanho ? new Blob(buffers,{type:tipo}) : null;
}
