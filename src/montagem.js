const $ = id => document.getElementById(id);

export function configurarMontagem(verificarAcesso, sessao) {
  const arquivos = $("arquivos-montagem");
  const lista = $("ordem-montagem");
  const status = $("status-montagem");
  const baixar = $("baixar-episodio");
  const botao = $("juntar-cenas");
  const form = $("form-montagem");
  let ordem = [];
  let saida;
  function renderizar() {
    lista.replaceChildren();
    ordem.forEach((arquivo, indice) => {
      const item = document.createElement("li");
      const subir = document.createElement("button");
      subir.type = "button";
      subir.textContent = "Subir";
      subir.disabled = indice === 0;
      subir.setAttribute("aria-label", `Subir ${arquivo.name}`);
      subir.onclick = () => {
        [ordem[indice - 1], ordem[indice]] = [ordem[indice], ordem[indice - 1]];
        renderizar();
      };
      item.append(arquivo.name, " ", subir);
      lista.append(item);
    });
  }
  const limparSaida = () => {
    if (saida) URL.revokeObjectURL(saida);
    baixar.hidden = true;
    baixar.removeAttribute("href");
  };
  arquivos.onchange = () => { ordem = Array.from(arquivos.files); renderizar(); limparSaida(); };
  sessao.addEventListener("abort", () => {
    limparSaida();
    form.reset();
    lista.replaceChildren();
    status.textContent = "";
    botao.disabled = arquivos.disabled = false;
  }, {once:true});
  form.onsubmit = async event => {
    event.preventDefault();
    if (!ordem.length || ordem.length > 15) { status.textContent = "Selecione de 1 a 15 vídeos para montar o episódio."; return; }
    const tipos = ["video/mp4;codecs=avc1.420034,mp4a.40.2","video/webm;codecs=vp8,opus"];
    const tipo = typeof MediaRecorder !== "undefined" && tipos.find(t => MediaRecorder.isTypeSupported(t));
    if (!tipo || !window.AudioContext) { status.textContent = "Use uma versão atual do Chrome ou Edge."; return; }
    limparSaida();
    const fila = ordem.slice();
    botao.disabled = arquivos.disabled = true;
    const audio = new AudioContext();
    const som = audio.createMediaStreamDestination();
    const video = document.createElement("video");
    video.playsInline = true;
    audio.createMediaElementSource(video).connect(som);
    const tela = document.createElement("canvas");
    tela.width = 720;
    tela.height = 1280;
    const ctx = tela.getContext("2d");
    const imagem = tela.captureStream(30);
    const midia = new MediaStream([...imagem.getTracks(), ...som.stream.getTracks()]);
    const partes = [];
    let recorder;
    let ticker;
    let entrada;
    try {
      await audio.resume();
      if (!await verificarAcesso()) throw new Error("Não foi possível confirmar o acesso da sua conta.");
      sessao.throwIfAborted();
      recorder = new MediaRecorder(midia, {mimeType:tipo});
      recorder.ondataavailable = e => { if (e.data.size) partes.push(e.data); };
      const pronto = new Promise(resolve => { recorder.onstop = resolve; });
      ticker = setInterval(() => {
        if (!video.videoWidth || video.readyState < 2) return;
        const escala = Math.min(tela.width / video.videoWidth, tela.height / video.videoHeight);
        const w = video.videoWidth * escala;
        const h = video.videoHeight * escala;
        ctx.fillStyle = "black";
        ctx.fillRect(0,0,tela.width,tela.height);
        ctx.drawImage(video,(tela.width-w)/2,(tela.height-h)/2,w,h);
      }, 33);
      for (const [indice, arquivo] of fila.entries()) {
        sessao.throwIfAborted();
        status.textContent = `Montando cena ${indice + 1} de ${fila.length}. Mantenha esta aba aberta.`;
        if (entrada) URL.revokeObjectURL(entrada);
        entrada = URL.createObjectURL(arquivo);
        video.src = entrada;
        await aguardarVideo(video,"loadeddata",sessao,12000);
        if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error(`Não consegui ler ${arquivo.name}.`);
        if (indice === 0) recorder.start();
        else recorder.resume();
        const fim = aguardarVideo(video,"ended",sessao,Math.min(2147483647,Math.ceil((video.duration+15)*1000)));
        await Promise.all([fim, video.play()]);
        if (indice < fila.length - 1) recorder.pause();
      }
      recorder.stop();
      await pronto;
      sessao.throwIfAborted();
      const blob = new Blob(partes,{type:tipo});
      if (!blob.size) throw new Error("O navegador não conseguiu exportar o episódio.");
      saida = URL.createObjectURL(blob);
      baixar.href = saida;
      baixar.download = `episodio.${tipo.startsWith("video/mp4") ? "mp4" : "webm"}`;
      baixar.hidden = false;
      status.textContent = "Episódio pronto para baixar.";
    } catch (error) {
      if (!sessao.aborted) status.textContent = error.name === "TimeoutError" ? "Não foi possível concluir a leitura de uma das cenas." : error.message;
    } finally {
      clearInterval(ticker);
      if (recorder && recorder.state !== "inactive") recorder.stop();
      video.pause();
      if (entrada) URL.revokeObjectURL(entrada);
      midia.getTracks().forEach(t => t.stop());
      await audio.close();
      if (!sessao.aborted) botao.disabled = arquivos.disabled = false;
    }
  };
  return files => {
    if (sessao.aborted || botao.disabled) return;
    arquivos.value = "";
    ordem = files.slice();
    renderizar();
    form.requestSubmit();
  };
}

function aguardarVideo(video, evento, sessao, prazo) {
  const eventos = new AbortController();
  const signal = AbortSignal.any([sessao,AbortSignal.timeout(prazo),eventos.signal]);
  return new Promise((resolve,reject) => {
    signal.throwIfAborted();
    const parar = () => reject(signal.reason);
    signal.addEventListener("abort",parar,{once:true});
    video.addEventListener(evento,resolve,{once:true,signal});
    video.addEventListener("error",() => reject(new Error("Não consegui ler um dos vídeos. Use arquivos MP4 válidos.")),{once:true,signal});
  }).finally(() => eventos.abort());
}
