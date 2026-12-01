import { mdiRobotOutline } from '@mdi/js';
import { Section } from '../../shared/components/Section';
import type { ModelInfo } from '../../shared/types/host';
import type { Theme } from '../../shared/types/theme';
import { ModelSelect } from './ModelSelect';

type Props = { ticketKey: string; models: ModelInfo; theme: Theme };

/** The model of each stage's agent runs, for this ticket only. The next run of the stage uses it. */
export function AgentModelsSection({ ticketKey, models, theme }: Props) {
  return (
    <Section
      icon={mdiRobotOutline}
      title="Agent models"
      caption="For this ticket only. The next run of the stage uses it."
      accent="neutral"
      theme={theme}
    >
      {models.stages.map((s) => (
        <ModelSelect key={s.id} ticketKey={ticketKey} stage={s} options={models.options} />
      ))}
    </Section>
  );
}
