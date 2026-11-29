import test from 'node:test';
import assert from 'node:assert/strict';
import { gerarNoFlow } from '../src/flow-conector.js';

test('reconstrói os vídeos na ordem das cenas e recusa um clipe incompleto', async () => {
  const origem = 'https://estudio-monetizeja.netlify.app';
  const browser = new EventTarget();
  globalThis.window = browser;
  globalThis.location = {origin:origem};
  let incompleto = false;
  browser.postMessage = msg => {
    if (msg.tipo !== 'gerar') return;
    queueMicrotask(() => {
      const enviar = (tipo,dados={}) => {
        const event = new Event('message');
        Object.assign(event,{origin:origem,source:browser,data:{canal:'monetizeja-flow',id:msg.id,tipo,...dados}});
        browser.dispatchEvent(event);
      };
      msg.cenas.forEach((cena,indice) => {
        const bytes = Buffer.from(cena);
        enviar('inicio-arquivo',{indice,bytes:bytes.length + Number(incompleto),mime:'video/mp4'});
        enviar('parte-arquivo',{indice,dados:bytes.toString('base64')});
        enviar('fim-arquivo',{indice});
      });
      enviar('concluido');
    });
  };
  try {
    const signal = new AbortController().signal;
    const arquivos = await gerarNoFlow(['clip um','clip dois'],() => {},signal);
    assert.deepEqual(arquivos.map(f => f.name),['cena-1.mp4','cena-2.mp4']);
    assert.deepEqual(await Promise.all(arquivos.map(f => f.text())),['clip um','clip dois']);
    incompleto = true;
    await assert.rejects(gerarNoFlow(['clip um'],() => {},signal),/vídeo chegou incompleto/i);
  } finally {
    delete globalThis.window;
    delete globalThis.location;
  }
});
