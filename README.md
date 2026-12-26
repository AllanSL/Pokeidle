# PokeIdle Companion — Grind & QoL (`pokeidle.io/app`)

Extensão Chrome/Edge (Manifest V3) criada sob medida para refinar a experiência idle no **pokeidle.io**, operando **100% via leitura visual da tela (DOM) e cliques naturais**, sem interceptar chamadas de API ou WebSocket.

---

## ✨ Funcionalidades (Separadas em 4 Abas)

### 1. Aba `⚔️ Grind` *(Foco Iniciante & Anti-Parada)*
- **🏥 Retorno Automático do Centro Pokémon:** Detecta quando todo o seu time desmaia (wipe) e o personagem fica parado no Centro Pokémon, aciona a cura (se necessário) e viaja de volta para a sua hunt automaticamente após alguns segundos.
- **🛡️ Recuo Inteligente Anti-Loop de Morte:** Se o seu time morrer repetidas vezes em poucos minutos na mesma rota (configurável, padrão: `2 mortes em 5 min`), a extensão recua sozinha para uma rota liberada mais fraca/segura em vez de ficar morrendo sem parar.
- **🚀 Otimizador de Hunt de XP:**
  - **Melhor Hunt XP (Rápido):** Abre o Mapa, filtra áreas liberadas compatíveis com o nível do seu Pokémon + **Vantagem Elemental** (`Fraco contra`) e viaja na hora.
  - **Testar Top 3 Rotas:** Mede na prática o XP/min e a segurança em até 3 rotas candidatas e fixa na campeã.
  - **Auto-Avanço por Nível:** Sobe de rota automaticamente a cada `+5` níveis ganhos.

### 2. Aba `🎯 Captura` *(Auto-Catch + Caçar Alvo e Parar)*
- **🎯 Caçar Pokémon Específico e Parar:**
  - Digite o nome de um ou mais Pokémon (ex: `Abra, Pikachu`) ou clique em **`Atual`** para usar o Pokémon da hunt atual.
  - Defina quantas unidades quer capturar (`1`, `3`, etc.).
  - Opção **"Jogar bola APENAS no alvo"**: economiza suas Pokébolas ignorando os outros caídos comuns da rota.
  - **Ação ao concluir a captura:**
    1. *Parar captura e continuar no XP* (para de gastar bolas e segue upando).
    2. *Pausar extensão + alerta sonoro*.
    3. *Voltar ao Centro Pokémon e parar*.
- **🔴 Auto-Captura Geral & ✨ Guardião de Shiny:** Prioriza caídos prestes a sumir (`acabando`) e garante prioridade máxima, alerta sonoro, bloqueio de troca de mapa e seleção da melhor bola sempre que aparecer um **Shiny**.

### 3. Aba `🐾 Equipe` *(Treino dos seus Pokémons)*
- Visualização ao vivo da equipe com nível, HP% e troca com 1 clique.
- **Modos de Rotação Automática:**
  - **Equilibrar Time:** Coloca o Pokémon elegível mais fraco para treinar.
  - **Meta de Nível:** Treina o Pokémon ativo até o nível definido (ex: `Nv 25`) e troca automaticamente para o próximo abaixo da meta.
  - **Tipo do Dia Sazonal:** Troca para um Pokémon do time que aproveite o bônus elemental diário do servidor.
- **🛡️ Resgate Automático de HP:** Em qualquer modo de treino, se o HP cair abaixo do limite (padrão `45%`), troca imediatamente para o Pokémon mais forte da equipe.
- **Auto-Evoluir Seguro:** Confere todos os requisitos antes de confirmar, ignora Eevee (evolução ramificada) e nunca gasta *Shiny Stone* sozinho.

### 4. Aba `⚙️ Extras` *(Avançado & QoL)*
- **Passe Diário & Prey Grátis:** Resgata automaticamente recompensas diárias gratuitas.
- **🍃 Modo Leve (Eco):** Reduz animações CSS pesadas para economizar CPU/bateria em segundo plano.
- **🗺️ Rota Top Catch & Fila `/hunt` Manual:** Ferramentas para completar Pokédex ou seguir listas de rotas quando avançar no jogo.
- **📜 Log de Eventos Recentes:** Histórico claro de retornos do Centro, capturas, shinies e trocas.

---

## 🚀 Como Instalar no Chrome / Edge / Brave

1. Abra o navegador e digite na barra de endereços:
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
   - Brave: `brave://extensions`
2. No canto superior direito, ative a chave **Modo do desenvolvedor** (*Developer mode*).
3. Clique em **Carregar sem compactação** (*Load unpacked*).
4. Selecione esta pasta: `c:\Users\allan\Downloads\Pokeidle`
5. Abra ou recarregue (`F5`) a aba do jogo em `https://pokeidle.io/app` — o painel flutuante **PokeIdle Companion** aparecerá no canto superior esquerdo (você pode arrastá-lo para onde preferir ou minimizar no botão `−`).

---

## 🛠️ Desenvolvimento & Testes

Caso edite algum arquivo dentro de `src/`:

```bash
npm run build   # Regera dist/content.js (e dist/pokeidle-companion.user.js)
npm test        # Roda a suíte de testes automatizados
```
