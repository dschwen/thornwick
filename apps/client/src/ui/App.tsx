import { t } from '../i18n';
import { game, quitToMenu } from '../session';
import { isOpen, ui } from '../state/store';
import { Abilities } from './Abilities';
import { Console } from './Console';
import { Cutscene } from './Cutscene';
import { Dialogue } from './Dialogue';
import { Editor } from './Editor';
import { EndingScreen } from './Ending';
import { GameMenu } from './GameMenu';
import { AbilityBar, ContextMenu, Help, Hover, HudTop, Log, PartyBar, Toast } from './Hud';
import { Containers, Craft, Inventory, Shop } from './Inventory';
import { Journal } from './Journal';
import { MapPanel } from './MapPanel';
import { Menu } from './Menu';
import { KeyBindings } from './Options';

export function App() {
  const phase = ui.phase.value;
  void ui.panels.value;
  if (phase === 'menu') return <Menu />;
  if (phase === 'loading')
    return (
      <div class="loading">
        <div>{ui.loadingText.value}</div>
        {ui.error.value && (
          <div class="error">
            {ui.error.value} <button onClick={quitToMenu}>{t('ui.main_menu')}</button>
          </div>
        )}
      </div>
    );
  if (!game.value) return null;
  if (ui.cutscene.value) return <div class="hud"><Cutscene /></div>;
  return (
    <div class="hud">
      <HudTop />
      <PartyBar />
      {!ui.dialogue.value && <AbilityBar />}
      <Log />
      <Toast />
      <Hover />
      <Containers />
      {ui.dialogue.value && <Dialogue />}
      {ui.shop.value && <Shop />}
      {ui.craft.value && <Craft />}
      {isOpen('inventory') && <Inventory />}
      {isOpen('journal') && <Journal />}
      {isOpen('map') && <MapPanel />}
      {isOpen('abilities') && <Abilities />}
      {isOpen('help') && <Help />}
      {isOpen('console') && <Console />}
      {isOpen('editor') && <Editor />}
      {isOpen('menu') && <GameMenu />}
      {isOpen('keys') && <KeyBindings />}
      <ContextMenu />
      {ui.ending.value && <EndingScreen />}
      {ui.error.value && (
        <div class="modal">
          <div class="ui-panel error-box">
            <p>{ui.error.value}</p>
            <button onClick={quitToMenu}>{t('ui.main_menu')}</button>
          </div>
        </div>
      )}
    </div>
  );
}
