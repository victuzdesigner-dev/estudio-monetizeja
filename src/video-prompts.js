const $ = id => document.getElementById(id);

export function separarPrompts(texto) {
  return texto.trim().split(/\r?\n[ \t]*\r?\n(?:[ \t]*\r?\n)*/).map(p => p.trim()).filter(Boolean);
}

export function configurarPrompts(requisitar, sessao, montar) {
  const form = $("form-prompts");
  const botao = $("gerar-prompts");
  const campo = $("prompts-episodio");
  const chave = $("chave-video");
  const aceite = $("aceite-video");
  const status = $("status-prompts");
  let fila;
  sessao.addEventListener("abort", () => {
    form.reset();
    status.textContent = "";
    botao.textContent = "Gerar e montar episódio";
    botao.disabled = campo.disabled = chave.disabled = aceite.disabled = false;
    fila = undefined;
  }, {once:true});
  form.onsubmit = async event => {
    event.preventDefault();
    if (botao.disabled) return;
    const prompts = separarPrompts(campo.value);
    if (!prompts.length || prompts.length > 5 || prompts.some(p => p.length > 2500)) {
      status.textContent = "Cole de 1 a 5 prompts de até 2.500 caracteres, separados por uma linha em branco.";
      return;
    }
    if (!aceite.checked) return;
    const token = chave.value.trim();
    const assinatura = JSON.stringify(prompts);
    if (fila?.assinatura !== assinatura || fila?.token !== token) {
      fila = {assinatura,token,cenas:prompts.map(prompt => ({prompt}))};
    }
    const {cenas} = fila;
    botao.disabled = campo.disabled = chave.disabled = aceite.disabled = true;
    try {
      for (const [indice,cena] of cenas.entries()) {
        if (cena.video) continue;
        sessao.throwIfAborted();
        status.textContent = `Cena ${indice + 1} de ${cenas.length} · gerando no Gemini…`;
        if (!cena.id) {
          if (cena.envioIncerto) throw new Error(`O Gemini não confirmou o envio da cena ${indice + 1}. Confira o histórico antes de iniciar outra geração.`);
          cena.envioIncerto = true;
          const tarefa = await requisitar("/api/video-gerar", {prompt:cena.prompt,aceitouCusto:true}, token, sessao);
          cena.id = tarefa.id;
          cena.arquivo = tarefa.arquivo;
        }
        const prazo = Date.now() + 12 * 60 * 1000;
        while (!cena.video && Date.now() < prazo) {
          sessao.throwIfAborted();
          if (!cena.arquivo) {
            const tarefa = await requisitar("/api/video-estado", {id:cena.id}, token, sessao);
            cena.arquivo = tarefa.arquivo;
          }
          if (cena.arquivo) {
            const blob = await requisitar("/api/video-arquivo", {id:cena.arquivo}, token, sessao);
            if (blob?.size) cena.video = new File([blob],`cena-${indice + 1}.mp4`,{type:"video/mp4"});
          }
          if (!cena.video) await new Promise(resolve => setTimeout(resolve,6000));
        }
        if (!cena.video) throw new Error(`A cena ${indice + 1} ainda está em processamento. Use Continuar para consultar a mesma geração.`);
      }
      sessao.throwIfAborted();
      status.textContent = "Clipes recebidos. Montando o episódio…";
      montar(cenas.map(cena => cena.video));
    } catch (erro) {
      if (!sessao.aborted) status.textContent = erro.message;
    } finally {
      if (!sessao.aborted) {
        botao.textContent = cenas.some(c => c.id) ? "Continuar ou montar novamente" : "Gerar e montar episódio";
        botao.disabled = campo.disabled = chave.disabled = aceite.disabled = false;
        aceite.checked = false;
      }
    }
  };
}
