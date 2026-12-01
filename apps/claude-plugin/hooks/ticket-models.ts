import type { EngineInterface } from 'claude-code';
import { atb, reloadTicket } from './cli';
import { hex, kit, type Ctx } from './kit';
import type { Models } from './types';

/** A model alias (`opus`) as a name for people (`Opus`). */
const modelName = (m: string) => m.charAt(0).toUpperCase() + m.slice(1);

/** The model of each stage's agent runs, for this ticket only. The next run of the stage uses it. */
export function ticketModels(
  $: EngineInterface,
  ctx: Ctx,
  key: string,
  models: Models | undefined
) {
  const { Box, Button } = ctx.els;
  const { dim, sectionTitle } = kit(ctx);
  if (!models) {
    return [];
  }
  const choose = async (stage: string, model: string) => {
    await atb($, ['model', key, stage, model]);
    await reloadTicket($, key);
  };

  return [
    sectionTitle('models', 'Agent models', hex('neutral')),
    dim('For this ticket only. The next run of the stage uses it.'),
    ...models.stages.flatMap((s) => {
      const selected = s.chosen ?? s.default;
      return [
        dim(s.label),
        Box({
          key: `model-${s.id}`,
          flexDirection: 'row',
          columnGap: 1,
          flexWrap: 'wrap',
          children: models.options.map((m) =>
            Button({
              key: `model-${s.id}-${m}`,
              label: m === s.default ? `${modelName(m)} (default)` : modelName(m),
              variant: m === selected ? 'primary' : 'secondary',
              onPress: () => choose(s.id, m === s.default ? 'default' : m)
            })
          )
        })
      ];
    })
  ];
}
