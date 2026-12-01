import { mdiChevronDown } from '@mdi/js';
import {
  Label as AriaLabel,
  ListBox,
  ListBoxItem,
  Popover,
  Select,
  SelectValue
} from 'react-aria-components';
import { Button } from '../../shared/components/Button';
import { Icon } from '../../shared/components/Icon';
import type { ModelInfo } from '../../shared/types/host';
import { MENU_ITEM_CLASS, POPOVER_CLASS } from '../../shared/utils/classes';
import { cx } from '../../shared/utils/cx';
import { send } from '../../shared/utils/vscodeApi';

type Props = { ticketKey: string; stage: ModelInfo['stages'][number]; options: string[] };

/** A model alias (`opus`) as a name for people (`Opus`). */
const modelName = (m: string) => m.charAt(0).toUpperCase() + m.slice(1);

/** The model of one stage's agent runs for this ticket. The default is marked. */
export function ModelSelect({ ticketKey, stage, options }: Props) {
  const items = options.map((m) => ({
    id: m,
    label: m === stage.default ? `${modelName(m)} (default)` : modelName(m)
  }));

  return (
    <Select
      selectedKey={stage.chosen ?? stage.default}
      onSelectionChange={(k) =>
        send({
          type: 'setModel',
          key: ticketKey,
          stage: stage.id,
          model: k === stage.default ? null : String(k)
        })
      }
      className="grid grid-cols-[1fr_auto] items-center gap-2 py-1"
    >
      <AriaLabel className="text-[12.5px] text-soft">{stage.label}</AriaLabel>
      <Button
        variant="ghost"
        className="justify-between gap-2 border border-ink/10 px-2.5 py-1 text-[12.5px] text-soft"
      >
        <SelectValue />
        <Icon path={mdiChevronDown} size={14} />
      </Button>
      <Popover offset={4} className={cx(POPOVER_CLASS, 'min-w-[var(--trigger-width)]')}>
        <ListBox items={items} className="outline-none">
          {(it) => (
            <ListBoxItem
              id={it.id}
              className={cx(
                MENU_ITEM_CLASS,
                'data-[selected]:font-medium data-[selected]:text-ink'
              )}
            >
              {it.label}
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </Select>
  );
}
