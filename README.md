# PokeIdle Companion — Grind & QoL (`pokeidle.io/app`)

Extensão Chrome/Edge (Manifest V3) criada sob medida para refinar a experiência idle no **pokeidle.io**, operando **100% via leitura visual da tela (DOM) e cliques naturais**, sem interceptar chamadas de API ou WebSocket.

---

## ✨ Funcionalidades (Separadas em 4 Abas — v1.7.0)

### 1. Aba `⚔️ Grind` *(Foco Iniciante, Centro Pokémon & XP)*
- **🏥 Cura na Enfermeira & Retorno Automático do Centro Pokémon:** Detecta quando o time desmaia (wipe), aciona a cura na Enfermeira e retorna para a hunt automaticamente.
- **⏳ Fila Inteligente em Combate:** Ao clicar em *Ir ao Centro, Curar e Voltar* (ou trocar de rota) no meio de uma luta, aguarda automaticamente os `3s` sem dar/tomar dano antes de executar a ação, sem disparar erro de combate.
- **🛡️ Recuo Inteligente Anti-Loop de Morte:** Se o time morrer repetidas vezes em poucos minutos na mesma rota, recua sozinho para uma rota liberada mais segura com boa vantagem elemental.
- **🎯 Top 3 Hunts Elementais & Dropdown Manual:** Calcula o multiplicador real de dano (`5.5×`, `2.5×`, `1×`, `0.33×`) usando os tipos das espécies do jogo, exibe as 3 melhores hunts com botão **Ir** e oferece um dropdown com todas as rotas liberadas.

### 2. Aba `🎯 Captura` *(Auto-Catch + Caçar Alvo por Rank)*
- **🎯 Caçar Pokémon Específico com Rank Mínimo e Parar:**
  - Digite o nome do(s) Pokémon (ex: `Abra, Pikachu`) ou clique em **`Atual`**, defina a quantidade e escolha o **Rank mínimo** (`Qualquer`, `≥ B`, `≥ A`, `≥ S` ou `S+`).
  - Exemplares abaixo do Rank mínimo são ignorados na contagem e a caça continua automaticamente até cair um com o Rank desejado.
  - Opção **"Jogar bola APENAS no alvo"** para economizar Pokébolas.
  - **Ação ao concluir:** *Parar captura e continuar no XP*, *Pausar extensão + alerta sonoro* ou *Voltar ao Centro Pokémon e parar*.
- **🔴 Auto-Captura Geral & ✨ Guardião de Shiny:** Prioriza caídos prestes a sumir (`acabando`) e dá prioridade máxima com alerta sonoro e melhor bola para **Shinies**.

### 3. Aba `🐾 Equipe` *(Rank de IV/Nota & Treino)*
- **🏆 Avaliador de Rank (`S+` até `D`) + Selos na Interface do Jogo:** Calcula IV total (`0–186`), os 6 IVs individuais (`HP/Atk/Def/SpA/SpD/Spe`), Potência (`P`), Qualidade (`Q`) e a Nota oficial do jogo, exibindo selos coloridos tanto na aba quanto direto na barra lateral do jogo (com alerta dourado `★Box` se houver um exemplar melhor no Box).
- **🔄 Rotação Inteligente & Resgate de HP:** Modos *Equilibrar Time*, *Meta de Nível* e *Tipo do Dia Sazonal* com troca automática de resgate se o HP cair abaixo do limite.
- **Auto-Evoluir Seguro:** Confere requisitos, ignora Eevee e nunca gasta *Shiny Stone* sozinho.

### 4. Aba `⚙️ Extras` *(Avançado & QoL)*
- **Passe Diário & Prey Grátis:** Resgata automaticamente recompensas diárias gratuitas.
- **🏷️ Selos na Interface do Jogo & 🍃 Modo Leve (Eco):** Controles para exibir/ocultar os selos de Rank no jogo e reduzir animações CSS.
- **🗺️ Rota Top Catch, Fila `/hunt` Manual & 📜 Eventos Recentes.**

---

## 🚀 Como Instalar no Opera / Chrome / Edge / Brave

1. Abra o navegador e digite na barra de endereços:
   - Opera: `opera://extensions`
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
   - Brave: `brave://extensions`
2. Ative a chave **Modo do desenvolvedor** (*Developer mode*).
3. Clique em **Carregar sem compactação** (*Load unpacked*).
4. Selecione a pasta raiz deste repositório (onde está o `manifest.json`).
5. Abra ou recarregue (`F5`) a aba do jogo em `https://pokeidle.io/app`.

---

## 🛠️ Desenvolvimento & Testes

Caso edite algum arquivo dentro de `src/`:

```bash
npm run build   # Regera dist/content.js (e dist/pokeidle-companion.user.js)
npm test        # Roda a suíte de testes automatizados
```
