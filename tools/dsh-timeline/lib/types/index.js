import { TimelineError } from "./error.js";
import { Config, liveConfig } from "./config.js";
import { registerProjection } from "./projection.js";
import { installTools } from "./tools.js";
import { installReports } from "./reports.js";
import { installGuidance } from "./guidance.js";
import { installReminders } from "./reminders.js";
import { TimelineStorage } from "./storage.js";
import { installCommand } from "./command.js";
import { installDelegation, planningOwner } from "./delegation.js";
export { Config };
export const name = 'timeline';
export const inject = [
    'agents',
    'sessions',
    'sessionProjections',
    'tools',
    'llm',
    'systemPrompt',
];
/**
 * Install Timeline for the profile's agents and client.
 * @param ctx Plugin context.
 * @param input Loader-owned Timeline settings.
 */
export async function apply(ctx, input) {
    const standalone = [...(ctx.get('loader')?.entries() ?? [])].some(entry => !entry.disabled && entry.options.name.replace(/^cordis:/u, '') === '@magolor/dsh-timeline');
    if (standalone)
        throw new TimelineError('Disable the standalone Timeline plugin before enabling experimental Timeline.', 'TIMELINE_PLUGIN_CONFLICT');
    let browserLanguage;
    const config = liveConfig(input, () => {
        const locale = ctx.get('settings')?.describe({ redactSecrets: true }).find(item => item.ns === 'locale');
        const value = locale?.value;
        return typeof value === 'object' && value !== null && 'preference' in value &&
            typeof value.preference === 'string'
            ? value.preference
            : browserLanguage ?? Intl.DateTimeFormat().resolvedOptions().locale;
    });
    const projection = await registerProjection(ctx);
    const storage = new TimelineStorage(ctx, projection, config, (language) => { browserLanguage = language; });
    installTools(ctx, config, storage);
    const owns = planningOwner(ctx);
    installDelegation(ctx, owns);
    installCommand(ctx, storage);
    installGuidance(ctx, config, storage, owns);
    installReminders(ctx, config, storage, owns);
    installReports(ctx, config, storage, owns);
}
//# sourceMappingURL=index.js.map