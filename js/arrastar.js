/* A pega dedicada mantém a rolagem disponível no restante da linha. */
export function listaArrastavel(lista, { itemSel, pegaSel, aoSoltar, podeMover = () => true }) {
  const itens = () => [...lista.querySelectorAll(itemSel)];
  const salvar = item => aoSoltar(itens().map(node => node.dataset.id), item.dataset.id);
  let arrasto;

  for (const pega of lista.querySelectorAll(pegaSel)) {
    // :scope se refere à lista nos seletores recebidos.
    const item = itens().find(node => node.contains(pega));
    if (!item) continue;

    pega.addEventListener('keydown', event => {
      const passo = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
      if (!passo || arrasto || pega.disabled || !podeMover()) return;
      event.preventDefault();
      const ordem = itens();
      const vizinho = ordem[ordem.indexOf(item) + passo];
      if (!vizinho) return;
      if (passo < 0) vizinho.before(item);
      else vizinho.after(item);
      pega.focus({ preventScroll: true });
      item.scrollIntoView({ block: 'nearest' });
      salvar(item);
    });

    pega.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !event.isPrimary || arrasto || pega.disabled || !podeMover()) return;
      const { pointerId, clientY: inicio } = event;
      const ordem = itens();
      const ponto = inicio - item.getBoundingClientRect().top;
      let y = inicio, quadro, movendo = false;
      arrasto = item;

      // A lista fica no lugar durante a troca das linhas e mantém a captura do ponteiro.
      const posicionar = () => {
        item.style.transform = '';
        const base = item.getBoundingClientRect();
        item.style.transform = `translateY(${y - ponto - base.top}px)`;
        const centro = y - ponto + base.height / 2;
        const outros = itens().filter(node => node !== item);
        const destino = outros.find(node => {
          const linha = node.getBoundingClientRect();
          return centro < linha.top + linha.height / 2;
        });
        if (destino ? item.nextElementSibling === destino : item === lista.lastElementChild) return;
        lista.insertBefore(item, destino || null);
        item.style.transform = '';
        item.style.transform = `translateY(${y - ponto - item.getBoundingClientRect().top}px)`;
      };

      const rolar = () => {
        if (!lista.isConnected) { terminar(false); return; }
        const margem = 72;
        const distancia = Math.max(0, margem - y) - Math.max(0, y - (window.innerHeight - margem));
        if (distancia) {
          const antes = window.scrollY;
          window.scrollBy(0, -Math.sign(distancia) * Math.min(20, Math.abs(distancia) / 5));
          if (window.scrollY !== antes) posicionar();
        }
        quadro = requestAnimationFrame(rolar);
      };

      const mover = ev => {
        if (ev.pointerId !== pointerId) return;
        y = ev.clientY;
        if (!movendo) {
          if (Math.abs(y - inicio) < 6) return;
          movendo = true;
          lista.setPointerCapture(pointerId);
          item.classList.add('arrastando');
          lista.classList.add('arrastando-lista');
          quadro = requestAnimationFrame(rolar);
        }
        if (ev.cancelable) ev.preventDefault();
        posicionar();
      };

      const soltar = ev => { if (ev.pointerId === pointerId) terminar(true); };
      const cancelar = ev => { if (ev.pointerId === pointerId) terminar(false); };
      const perderCaptura = ev => { if (ev.target === lista) cancelar(ev); };
      const escapar = ev => { if (ev.key === 'Escape') terminar(false); };
      function terminar(confirmado) {
        arrasto = null;
        document.removeEventListener('pointermove', mover);
        document.removeEventListener('pointerup', soltar);
        document.removeEventListener('pointercancel', cancelar);
        document.removeEventListener('keydown', escapar);
        lista.removeEventListener('lostpointercapture', perderCaptura);
        if (lista.hasPointerCapture(pointerId)) lista.releasePointerCapture(pointerId);
        cancelAnimationFrame(quadro);
        item.style.transform = '';
        item.classList.remove('arrastando');
        lista.classList.remove('arrastando-lista');
        if (!movendo || !lista.isConnected) return;
        const mudou = ordem.some((node, i) => node !== lista.children[i]);
        if (!confirmado || !podeMover()) {
          if (mudou) lista.append(...ordem);
          return;
        }
        if (mudou) {
          pega.focus({ preventScroll: true });
          salvar(item);
        }
      }

      document.addEventListener('pointermove', mover, { passive: false });
      document.addEventListener('pointerup', soltar);
      document.addEventListener('pointercancel', cancelar);
      document.addEventListener('keydown', escapar);
      lista.addEventListener('lostpointercapture', perderCaptura);
    });
  }
}
