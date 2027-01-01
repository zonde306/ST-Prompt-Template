import { Message, GenerateAfterData, WorldInfoLoaded, Chat, ChatCompletionReady } from './defines';
import { eventSource, event_types, chat, messageFormatting, GenerateOptions, updateMessageBlock, substituteParams, this_chid, getCurrentChatId, appendMediaToMessage, addCopyToCodeBlocks, main_api } from '../../../../../../script.js';
import { prepareContext } from '../function/ejs';
import { STATE, checkAndSave, clonePreviousMessage } from '../function/variables';
import { extension_settings } from '../../../../../extensions.js';
import { getEnabledWorldInfoEntries, getRenderWorldInfoEntries, deactivateActivateWorldInfo, LoreBook, getEnabledLoreBooks, getActivatedWIEntries, WorldInfoDecorators, getWorldInfoEntries, WorldInfoEntry, activateWorldInfo } from '../function/worldinfo';
import { getCharacterDefine } from '../function/characters';
import { settings } from './ui';
import { activateRegex, deactivateRegex, applyRegex } from '../function/regex';
import { deactivatePromptInjection, setForceOutlet, applyOutletPromptsInjected } from '../function/inject';
import { updateTokens, escapePreContent, escapeReasoningBlocks, unescapeHtmlEntities } from '../utils/prompts';
import { evalTemplateHandler, evaluateWIEntities, evalTemplateWI } from '../utils/evaluate';
import { updateReasoningUI } from '../../../../../reasoning.js';
import { handleInjectPrompt } from '../features/inject-prompt';
import { handleInitialVariables } from '../features/initial-variables';
import { FunctionSandbox } from '../3rdparty/vm-browserify';
import { reportPromptTemplateError } from './errors';

let runID = 0;
let isFakeRun = false; // Avoid recursive processing
let isDryRun = false; // Is it preparation stage?
let generateBefore = '';
let generateType = '';

// just a randomly generated value
const regexFilterUUID = "a8ff1bc7-15f2-4122-b43b-ded692560538";

async function handleGenerateBefore(type: string, _data: GenerateOptions, dryRun: boolean) {
    if (settings.enabled === false)
        return;

    isDryRun = dryRun;
    if (dryRun)
        return;

    generateType = type;
    STATE.isInPlace = (type === 'swipe' || type === 'append' || type === 'continue' || type === 'appendFinal');
    console.debug(`[Prompt Template] start generate before on dryRun=${dryRun}, isInPlace=${STATE.isInPlace}`);

    deactivateRegex({ message: true });

    if (settings.generate_loader_enabled) {
        // Skip existing variables when generating in-place
        const env = await prepareContext(-1 - Number(STATE.isInPlace), {
            runType: 'generate',
            runID: runID++,
            message_id: undefined,
            swipe_id: undefined,
            is_last: undefined,
            is_user: undefined,
            is_system: undefined,
            name: undefined,
            isDryRun: false,
            generateType: generateType,
        });

        // [GENERATE:BEFORE] or @@generate_before
        const sandbox = settings.sandbox ? new FunctionSandbox() : null;
        try {
            generateBefore = await evaluateWIEntities(env, {
                decorator: '@@generate_before',
                comment: '[GENERATE:BEFORE]',
                sandbox,
            });
        } catch (error) {
            reportPromptTemplateError(error, {
                phase: 'generate_before',
                meta: { generateType },
            });
            console.error('[Prompt Template] Error in generateBefore:', error);
            generateBefore = '';
            throw error;
        } finally {
            sandbox?.destroy();
        }
    } else {
        generateBefore = '';
    }
}

async function handleWorldInfoLoaded(data: WorldInfoLoaded) {
    if (settings.enabled === false)
        return;

    // for preprocessing
    const env = await prepareContext(-1 - Number(STATE.isInPlace), {
        runType: 'generate',
        runID: runID++,
        message_id: undefined,
        swipe_id: undefined,
        is_last: undefined,
        is_user: undefined,
        is_system: undefined,
        name: undefined,
        isDryRun: false,
        generateType: data.type ?? generateType,
    });

    const sandbox = settings.sandbox ? new FunctionSandbox() : null;
    const applyDecorators = async function(type: 'characterLore' | 'globalLore' | 'personaLore' | 'chatLore') {
        // reverse to avoid index change
        for (let i = data[type].length - 1; i >= 0; i--) {
            const entry = data[type][i];
            const hdl = new WorldInfoDecorators(entry);
            let removal = false;
            if (hdl.isSpecialEntry) {
                data[type].splice(i, 1);
                removal = true;
                console.debug(`[Prompt Template] Remove ${type} of ${entry.world}/${entry.comment}/${entry.uid} from context when SpecialEntry`);
            } else if (!entry.disable && await hdl.isConditionFiltedEntry(env, { sandbox })) {
                data[type].splice(i, 1);
                removal = true;
                console.debug(`[Prompt Template] Remove ${type} of ${entry.world}/${entry.comment}/${entry.uid} from context when ConditionFiltedEntry`);
            } else if (!entry.disable && hdl.isPreprocessingEntry) {
                try {
                    const [ content, key, keysecondary ] = await evalTemplateWI(data[type][i], env, { sandbox });
                    data[type][i] = { ...entry, content, key, keysecondary};
                    console.debug(`[Prompt Template] Preprocess ${type} of ${entry.world}/${entry.comment}/${entry.uid}`);
                    if(settings.debug_enabled)
                        console.debug(content);
                } catch (error) {
                    reportPromptTemplateError(error, {
                        phase: 'worldinfo_preprocess',
                        where: `${entry.world}.${entry.comment}`,
                        meta: { type, world: entry.world, uid: entry.uid, comment: entry.comment },
                    });
                    console.error(`[Prompt Template] Error in ${type} preprocess entry: `, error, entry);
                    throw error;
                }
            } else if (!entry.disable && hdl.isPrivateEntry) {
                data[type][i] = { ...entry, content: `${hdl.decoratorContent}\n<% await (async()=>{%>${hdl.cleanContent}<%})(); %>` };
                console.debug(`[Prompt Template] Mark ${type} of ${entry.world}/${entry.comment}/${entry.uid} as private`);
            }

            if(!removal) {
                if(hdl.isForceActivation) {
                    await activateWorldInfo(entry.world, entry.uid, true);
                    console.debug(`[Prompt Template] Force activate ${type} of ${entry.world}/${entry.comment}/${entry.uid}`);
                } else if(hdl.isForceDeactivation) {
                    data[type][i] = { ...entry, disable: true };
                    console.debug(`[Prompt Template] Force deactivate ${type} of ${entry.world}/${entry.comment}/${entry.uid}`);
                }
            }
        }
    };

    try {
        // filter special entries
        await applyDecorators('characterLore');
        await applyDecorators('globalLore');
        await applyDecorators('personaLore');
        await applyDecorators('chatLore');
    } catch(error) {
        reportPromptTemplateError(error, {
            phase: 'worldinfo_loaded',
        });
        throw error;
    } finally {
        sandbox?.destroy();
    }

    const removeDuplicate = function(entry: WorldInfoEntry, type: 'characterLore' | 'globalLore' | 'personaLore' | 'chatLore'): string | null {
        const idx = data[type].findIndex(e => e.world === entry.world && e.uid == entry.uid);
        if (idx > -1) {
            data[type].splice(idx, 1);
            console.debug(`[Prompt Template] Remove duplicate ${type} of ${entry.world}/${entry.comment}/${entry.uid} from context when FORCE ACTIVATE WI`);
            return type;
        }

        return null;
    }

    // remove duplicate entry when force activate
    for (const entry of getActivatedWIEntries()) {
        let position = 'chatLore';
        position = removeDuplicate(entry, 'characterLore') ?? position;
        position = removeDuplicate(entry, 'globalLore') ?? position;
        position = removeDuplicate(entry, 'personaLore') ?? position;
        position = removeDuplicate(entry, 'chatLore') ?? position;

        // @ts-expect-error: 7053
        data[position].push(entry);
        console.debug(`[Prompt Template] Inject ${entry.world}/${entry.comment}/${entry.uid} to context as ${position}`);
    }
}

async function handleGenerateAfter(data: GenerateAfterData, dryRun?: boolean) {
    isDryRun = dryRun ?? isDryRun;

    if (isDryRun)
        return;

    if (settings.enabled === false)
        return;

    if(main_api === 'openai') {
        console.debug(`[Prompt Template] Skip generate after when main_api is openai`);
        return;
    }

    let chat = typeof data.prompt === 'string' ? [{ role: '', content: data.prompt }] : data.prompt;
    chat = await processGenerateAfter(chat, data.type ?? generateType);
    if(typeof data.prompt === 'string') {
        if(chat.length > 1) {
            data.prompt = chat.map(c => c.content).join('\n\n');
        } else {
            data.prompt = chat[0].content as string;
        }
    } else {
        data.prompt = chat;
    }
}

async function handleChatCompletionReady(data: ChatCompletionReady) {
    isDryRun = false;

    if(settings.enabled === false)
        return;
    if (settings.generate_enabled === false)
        return;

    data.messages = await processGenerateAfter(data.messages, data.type ?? generateType);
}

async function processGenerateAfter(chat: Chat[], type: string = generateType): Promise<Chat[]> {
    if(settings.enabled === false)
        return chat;

    // Only Format Prompt
    deactivateRegex({ basic: true });
    deactivateActivateWorldInfo();

    if (settings.generate_enabled === false)
        return chat;

    STATE.isDryRun = false;
    const start = Date.now();
    console.log(`[Prompt Template] start generate after ${chat.length} messages`);
    const worldEntries = await getEnabledWorldInfoEntries();

    // Skip existing variables when generating in-place
    const env = await prepareContext(-1 - Number(STATE.isInPlace), {
        runType: 'generate',
        runID: runID++,
        message_id: undefined,
        swipe_id: undefined,
        is_last: undefined,
        is_user: undefined,
        is_system: undefined,
        name: undefined,
        isDryRun: false,
        generateType: type,
        generateData: chat,
    });

    const sandbox = settings.sandbox ? new FunctionSandbox() : null;
    let collectPrompts = generateBefore;

    // Delaying the injection externally ensures that all content can be collected.
    setForceOutlet();

    try {
        for (const [idx, message] of chat.entries()) {
            // [GENERATE:x:BEFORE] or @@generate_before x
            const beforeMessage = settings.generate_loader_enabled === false
                ? ''
                : await evaluateWIEntities(env, {
                    comment: `[GENERATE:${idx}:BEFORE]`,
                    decorator: `@@generate_before ${idx}`,
                    entries: worldEntries,
                    buffer: collectPrompts,
                });

            // Plain text message
            if (typeof message.content === 'string') {
                // Processing
                const prompt = await evalTemplateHandler(
                    applyRegex(env, message.content, { generate: true, role: message.role }),
                    env,
                    `message #${idx + 1}(${message.role})`,
                    {
                        options: {
                            filename: `generate/${getCurrentChatId()}/${idx}`,
                            cache: settings.cache_enabled === 1, // enable for all
                        },
                        sandbox
                    }
                );

                // [GENERATE:x:AFTER] or @@generate_after x
                const afterMessage = settings.generate_loader_enabled === false
                    ? ''
                    : await evaluateWIEntities(env, {
                        comment: `[GENERATE:${idx}:AFTER]`,
                        decorator: `@@generate_after ${idx}`,
                        content: prompt,
                        entries: worldEntries,
                        buffer: collectPrompts + beforeMessage + prompt,
                    });

                if (prompt != null) {
                    message.content = beforeMessage + prompt + afterMessage;
                    collectPrompts += beforeMessage + prompt + afterMessage;
                }
            // Text mixed with attachments messages
            } else if (_.isArray(message.content)) {
                for (const content of message.content) {
                    // OAI format
                    if (content.type === 'text' && content.text) {
                        // Processing
                        const prompt = await evalTemplateHandler(
                            applyRegex(env, content.text, { generate: true, role: message.role }),
                            env,
                            `message #${idx + 1}(${message.role})`,
                            {
                                options: {
                                    filename: `generate/${getCurrentChatId()}/${idx}`,
                                    cache: settings.cache_enabled === 1, // enable for all
                                },
                                sandbox
                            }
                        );

                        // [GENERATE:x:AFTER] or @@generate_after x
                        const afterMessage = settings.generate_loader_enabled === false
                            ? ''
                            : await evaluateWIEntities(env, {
                                comment: `[GENERATE:${idx}:AFTER]`,
                                decorator: `@@generate_after ${idx}`,
                                content: prompt,
                                entries: worldEntries,
                                buffer: collectPrompts + beforeMessage + prompt,
                                sandbox,
                            });

                        if (prompt != null) {
                            content.text = beforeMessage + prompt + afterMessage;
                            collectPrompts += beforeMessage + prompt + afterMessage;
                        }
                    }
                }
            }
        }

        // [GENERATE:AFTER] or @@generate_after
        const after = settings.generate_loader_enabled === false
            ? ''
            : await evaluateWIEntities(env, {
                decorator: '@@generate_after',
                comment: '[GENERATE:AFTER]',
                content: collectPrompts,
                entries: worldEntries,
                buffer: generateBefore + collectPrompts,
                sandbox,
            });
        
        collectPrompts += after;

        if(generateBefore.trim()) {
            if(_.isString(chat[0].content)) {
                chat[0].content = generateBefore + chat[0].content;
            } else if(Array.isArray(chat[0].content)) {
                const idx = chat[0].content.findIndex(c => c.type === 'text');
                // @ts-expect-error: 2339
                chat[0].content[idx].text = generateBefore + chat[0].content[idx].text;
            }
        }
        if(after.trim()) {
            if(_.isString(chat[chat.length - 1].content)) {
                chat[chat.length - 1].content += after;
            } else if(Array.isArray(chat[chat.length - 1].content)) {
                // @ts-expect-error: 2339
                const idx = chat[chat.length - 1].content.findLastIndex(c => c.type === 'text');
                // @ts-expect-error: 2339
                chat[0].content[idx].text += after;
            }
        }

        if (settings.inject_loader_enabled) {
            // @INJECT xxx
            chat = await handleInjectPrompt(chat, env, { sandbox }) ?? chat;
        }
    } catch (error) {
        reportPromptTemplateError(error, {
            phase: 'generate_after',
            meta: { generateType: generateType },
        });
        console.error('[Prompt Template] Error processing prompt:', error);
        throw error;
    } finally {
        sandbox?.destroy();
        // reset force outlet
        setForceOutlet(false);
    }

    // apply external injection
    for (const message of chat) {
        if (typeof message.content === 'string') {
            message.content = applyOutletPromptsInjected(message.content);
        } else if (Array.isArray(message.content)) {
            for (const content of message.content) {
                if (content.type === 'text' && typeof content.text === 'string') {
                    content.text = applyOutletPromptsInjected(content.text);
                }
            }
        }
    }

    generateBefore = '';

    const end = Date.now() - start;
    console.log(`[Prompt Template] processing ${chat.length} messages in ${end}ms`);

    await checkAndSave();
    updateTokens(collectPrompts, 'send');

    // cleanup
    deactivateActivateWorldInfo();
    deactivateRegex({ generate: true, basic: true });
    deactivatePromptInjection();
    STATE.isInPlace = false;

    return chat;
}

async function handleMessageRender(message_id: string, type?: string, isDryRun?: boolean) {
    if (settings.enabled === false)
        return;
    if (settings.render_enabled === false)
        return;

    // Prevent infinite recursion
    if (isFakeRun) return;

    // Is it just a re-render?
    STATE.isDryRun = !!isDryRun;

    const start = Date.now();

    const message_idx = parseInt(message_id);
    if (isNaN(message_idx) || message_idx < 0 || message_idx >= chat.length) {
        console.warn(`[Prompt Template] chat message #${message_id} invalid`);
        return;
    }

    if(settings.depth_limit > -1 && chat.length - message_idx - 1 > settings.depth_limit) {
        console.debug(`[Prompt Template] Reached message limit ${settings.depth_limit} of message ${message_id}`);
        return;
    }

    const message: Message = chat[message_idx];
    if (!message) {
        console.error(`[Prompt Template] chat message #${message_id} not found`);
        return;
    }

    const parent = $(`div.mes[mesid="${message_id}"]`);
    const container = parent?.find('.mes_text');
    // don't render if the message is swping (with generating)
    if (!container?.text() || !message.mes || message.mes === '...' || message.mes === message.swipes?.[message.swipe_id! - 1]) {
        console.info(`[Prompt Template] chat message #${message_id}.${message.swipe_id} is generating`);
        return;
    }

    // initialize at least once
    if (isDryRun && !message?.is_ejs_processed?.[message.swipe_id || 0])
        STATE.isDryRun = isDryRun = false;

    const env = await prepareContext(message_idx, {
        runType: 'render',
        message_id: message_idx,
        swipe_id: message.swipe_id,
        runID: runID++,
        is_last: message_idx >= chat.length - 1,
        is_user: message.is_user,
        is_system: message.is_system,
        name: message.name,
        isDryRun: isDryRun,
        generateType: '',
    });

    // Use messageFormatting to convert the content into HTML code within `<%= ... %>`
    function escaper(markup: string): string {
        return messageFormatting(markup, message.name ?? '', !!message.is_system, !!message.is_user, message_idx);
    }

    // Both hooks must see the same snapshot, even if message EJS enables the loader mid-render.
    const worldEntries = await getRenderWorldInfoEntries();
    const sandbox = settings.sandbox ? new FunctionSandbox() : null;
    let newContent: string | null = null;
    let content: string | null = null;

    try {
        // [RENDER:BEFORE] or @@render_before
        const before = settings.render_loader_enabled === false
            ? ''
            : await evaluateWIEntities(env, {
                escaper,
                msgId: message_idx,
                decorator: '@@render_before',
                comment: '[RENDER:BEFORE]',
                entries: worldEntries,
                sandbox
            });

        if (!isDryRun && settings.raw_message_evaluation_enabled) {
            env.runType = 'render_permanent';
            // Execute and overwrite the original message, avoiding secondary execution.
            const newContent = await evalTemplateHandler(
                escapeReasoningBlocks(
                    applyRegex(
                        env,
                        message.mes,
                        {
                            message: true,
                            user: message.is_user,
                            assistant: !message.is_user && !message.is_system,
                            system: message.is_system,
                            depth: chat.length - message_idx - 1,
                            before: true,
                            after: false,
                            html: false,
                        }
                    )
                ),
                env,
                `chat #${message_idx}.${message.swipe_id} raw`,
                {
                    options: {
                        filename: `render_permanent/${getCurrentChatId()}/${message_id}/${message.swipe_id}`,
                        cache: false, // evaluate only once, no caching required
                    },
                    sandbox
                }
            );
            env.runType = 'render';
            if (newContent != null) {
                // Permanent modification
                message.mes = newContent;
                updateMessageBlock(message_idx, message, { rerenderMessage: true });
            }
        }

        const rawContent = container.html() as string;

        const opts = {
            escaper,
            options: {
                openDelimiter: '&lt;',
                closeDelimiter: '&gt;',
                filename: `render/${getCurrentChatId()}/${message_id}/${message.swipe_id}`,
                cache: settings.cache_enabled === 1, // enable for all
            },
        };

        content = settings.code_blocks_enabled === false ? escapePreContent(rawContent, opts.options) : rawContent;

        newContent = await evalTemplateHandler(
            // Fixed an issue where HTML escaping prevented code execution.
            unescapeHtmlEntities(
                escapeReasoningBlocks(
                    applyRegex(
                        env,
                        content,
                        {
                            message: true,
                            user: message.is_user,
                            assistant: !message.is_user && !message.is_system,
                            system: message.is_system,
                            worldinfo: false,
                            depth: chat.length - message_idx - 1,
                            before: false,
                            html: true,
                        }
                    ),
                    opts
                )
            ),
            env,
            `chat #${message_idx}.${message.swipe_id}`,
            { ...opts, sandbox }
        );

        // [RENDER:AFTER] or @@render_after
        const after = settings.render_loader_enabled === false
            ? ''
            : await evaluateWIEntities(env, {
                escaper,
                msgId: message_idx,
                decorator: '@@render_after',
                comment: '[RENDER:AFTER]',
                content: newContent,
                entries: worldEntries,
                sandbox,
            });

        if (newContent != null)
            newContent = before + newContent + after;
    } catch(error) {
        reportPromptTemplateError(error, {
            phase: 'message_render',
            where: `chat #${message_idx}.${message.swipe_id}`,
            meta: {
                messageId: message_idx,
                swipeId: message.swipe_id ?? 0,
                isDryRun: Boolean(isDryRun),
            },
        });
        console.error(`Error processing message #${message_idx}:`, error);
        newContent = null;
    } finally {
        sandbox?.destroy();
    }

    // update if changed
    if (newContent && newContent !== content) {
        container.html(newContent);
        updateReasoningUI(parent);
        addCopyToCodeBlocks(parent);
        appendMediaToMessage(message, parent);
    }

    // Because the `<pre>` tag has been modified, and other extensions need to access it, a re-rendering is required to display the new content.
    if (newContent?.includes('<pre>') && isDryRun) {
        isFakeRun = true; // Prevent infinite recursion
        console.debug(`[HTML] rendering #${message_idx} message`);
        if (message.is_user) {
            await eventSource.emit(event_types.USER_MESSAGE_RENDERED, message_id);
        } else if (!message.is_system) {
            await eventSource.emit(event_types.CHARACTER_MESSAGE_RENDERED, message_id, type);
        }
        isFakeRun = false;
    }

    if (!message.is_ejs_processed)
        message.is_ejs_processed = [];
    message.is_ejs_processed[message.swipe_id || 0] = true;

    const end = Date.now() - start;
    console.log(`[Prompt Template] processing #${message_idx} messages in ${end}ms`);

    if (!isDryRun) {
        await checkAndSave();
        updateTokens(container.text(), 'receive');
    }
}

// export for command
export async function handlePreloadWorldInfo(chat_filename?: string, force: boolean = false) {
    if (settings.enabled === false)
        return;

    // Complete cleanup
    deactivateRegex({ basic: true, message: true, generate: true }, 999);
    deactivateActivateWorldInfo();
    deactivatePromptInjection(999);
    STATE.schema = undefined;

    if (settings.preload_worldinfo_enabled === false && !force)
        return;
    if (!chat_filename && !force)
        return;

    STATE.isDryRun = true;
    const start = Date.now();

    console.log(`[Prompt Template] *** PRELOADING WORLD INFO ***`);
    const worldEntries = await getEnabledWorldInfoEntries();
    const enabledWorldInfo = worldEntries
        .filter(data => {
            const hdl = new WorldInfoDecorators(data);
            return hdl.isEnabled && hdl.isPreloadEntry;
        });

    const env = await prepareContext(-1, {
        runType: 'preparation',
        runID: runID++,
        message_id: undefined,
        swipe_id: undefined,
        is_last: undefined,
        is_user: undefined,
        is_system: undefined,
        name: undefined,
        isDryRun: true,
        generateType: '',
    });

    const sandbox = settings.sandbox ? new FunctionSandbox() : null;

    try {
        await handleInitialVariables(env, worldEntries, { sandbox });

        let prompts = '';
        console.log(`[Prompt Template] *** EVALUATING ${enabledWorldInfo.length} WORLD INFO ***`);
        console.debug(enabledWorldInfo);

        // Although it's not currently being generated, some work items require it.
        // [GENERATE:BEFORE] or @@generate_before
        if (settings.generate_loader_enabled) {
            prompts += await evaluateWIEntities(
                env,
                {
                    decorator: '@@generate_before',
                    comment: '[GENERATE:BEFORE]',
                    entries: worldEntries, preload: true,
                    sandbox,
                }
            );
        }

        for (const data of enabledWorldInfo) {
            prompts += await evalTemplateHandler(
                substituteParams(data.content),
                _.merge(env, { world_info: data }),
                `worldinfo ${data.world}.${data.comment}`,
                {
                    options: {
                        filename: `worldinfo/${data.world}/${data.uid}-${data.comment}`,
                        cache: settings.cache_enabled === 1 || settings.cache_enabled === 2, // enable for all or worldinfo
                    },
                    sandbox
                },
            );
        }

        const charaDef = getCharacterDefine();
        if (charaDef?.description || charaDef?.scenario) {
            const content = (charaDef.description || '') + '\n---\n' + (charaDef.scenario || '');
            prompts += await evalTemplateHandler(
                content,
                env,
                `character ${charaDef.name}`,
                {
                    options: {
                        filename: `character/${charaDef.name}`,
                        cache: settings.cache_enabled === 1, // enable for all
                    },
                    sandbox
                }
            );
        }

        // [GENERATE:AFTER] or @@generate_after
        if (settings.generate_loader_enabled) {
            await evaluateWIEntities(
                env,
                {
                    decorator: '@@generate_after',
                    comment: '[GENERATE:AFTER]',
                    content: prompts,
                    entries: worldEntries,
                    preload: true,
                    sandbox,
                });
        }
    } catch(error) {
        reportPromptTemplateError(error, {
            phase: 'worldinfo_preload',
        });
        console.error('[Prompt Template] Error processing world info:', error);
        throw error;
    } finally {
        sandbox?.destroy();
    }

    const end = Date.now() - start;
    console.log(`[Prompt Template] processing ${enabledWorldInfo.length} world info in ${end}ms`);

    // avoid multiple updates
    if (chat.length > 1) {
        console.log('[Prompt Template] *** UPDATE ALL MESSAGES ***');
        for (const mes of $('div.mes[mesid]')) {
            const message_id = $(mes).attr('mesid');
            if (message_id) {
                // Refresh the rendering of all floors.
                await handleMessageRender(message_id, 'preload', true);
            }
        }
    }
}

async function handleRefreshWorldInfo(world: string, _data: LoreBook) {
    if (settings.enabled === false)
        return;
    if (settings.preload_worldinfo_enabled === false)
        return;
    if (!this_chid)
        return;

    const start = Date.now();
    console.log(`[Prompt Template] *** REFRESHING WORLD INFO: ${world} ***`);

    const enabled = getEnabledLoreBooks();
    if (!enabled.includes(world))
        return;

    const worldInfoEntries = await getWorldInfoEntries(world);
    console.debug(worldInfoEntries);

    const worldInfoData = worldInfoEntries
        .filter(data => {
            const hdl = new WorldInfoDecorators(data);
            return hdl.isEnabled && hdl.isPreloadEntry;
        });
    
    const env = await prepareContext(-1, {
        runType: 'preparation',
        runID: runID++,
        message_id: undefined,
        swipe_id: undefined,
        is_last: undefined,
        is_user: undefined,
        is_system: undefined,
        name: undefined,
        isDryRun: true,
        generateType: '',
    });

    const sandbox = settings.sandbox ? new FunctionSandbox() : null;

    try {
        await handleInitialVariables(env, await getWorldInfoEntries(world), { sandbox });

        let prompts = '';

        if (settings.generate_loader_enabled) {
            prompts += await evaluateWIEntities(
                env,
                {
                    decorator: '@@generate_before',
                    comment: '[GENERATE:BEFORE]',
                    entries: worldInfoEntries,
                    sandbox,
                }
            );
        }

        for (const data of worldInfoData) {
            prompts += await evalTemplateHandler(
                substituteParams(data.content),
                _.merge(env, { world_info: data }),
                `worldinfo ${data.world}.${data.comment}`,
                {
                    options: {
                        filename: `worldinfo/${data.world}/${data.uid}-${data.comment}`,
                        cache: settings.cache_enabled === 1 || settings.cache_enabled === 2, // enable for all or worldinfo
                    },
                    sandbox
                },
            );
        }

        if (settings.generate_loader_enabled) {
            await evaluateWIEntities(
                env,
                {
                    decorator: '@@generate_after',
                    comment: '[GENERATE:AFTER]',
                    content: prompts,
                    entries: worldInfoEntries,
                    sandbox,
                }
            );
        }
    } catch(error) {
        reportPromptTemplateError(error, {
            phase: 'worldinfo_refresh',
            meta: { world },
        });
        console.error('[Prompt Template] Error processing world info:', error);
        throw error;
    } finally {
        sandbox?.destroy();
    }

    const end = Date.now() - start;
    console.log(`[Prompt Template] processing ${worldInfoData.length} world info in ${end}ms`);
}

async function handleFilterInstall(_type: string, _options: GenerateOptions, dryRun: boolean) {
    if (settings.enabled === false)
        return;
    if (dryRun)
        return;

    // Remove all `<% ... %>` blocks from the chat messages.
    const idx = extension_settings.regex.findIndex(x => x.id === regexFilterUUID);
    if (settings.filter_message_enabled && idx === -1) {
        activateRegex('/<%(?![%])([\\s\\S]*?)(?<!%)%>/g', '', { uuid: regexFilterUUID });
        console.debug('[Prompt Template] inject regex filter');
    } else if (!settings.filter_message_enabled && idx > -1) {
        deactivateRegex({ uuid: regexFilterUUID });
        console.debug('[Prompt Template] remove regex filter');
    }
}

async function handleMessageCreated(message_id: number, type?: string) {
    if(settings.enabled === false)
        return;

    if(type === 'append' ||
        type === 'continue' ||
        type === 'appendFinal' ||
        type === 'first_message' ||
        type === 'impersonate')
        return;
    
    clonePreviousMessage(message_id);
}

async function handleCustomGenerated(data: { message: string }, generationId: string) {
    if (settings.enabled === false)
        return;
    if (settings.render_enabled === false)
        return;
    if(settings.raw_message_evaluation_enabled === false)
        return;

    const start = Date.now();

    const env = await prepareContext(undefined, {
        runID: runID++,
        message_id: undefined,
        swipe_id: undefined,
        is_last: undefined,
        is_user: undefined,
        is_system: undefined,
        name: undefined,
        isDryRun: false,
        generateType: 'custom',
    });

    let newContent = null;
    const sandbox = settings.sandbox ? new FunctionSandbox() : null;
    try {
        newContent = await evalTemplateHandler(
            escapeReasoningBlocks(
                applyRegex(
                    env,
                    data.message,
                    {
                        message: true,
                        user: false,
                        assistant: true,
                        system: false,
                        depth: 0,
                        before: true,
                        after: false,
                        html: false,
                    }
                )
            ),
            env,
            `custom #${generationId}`,
            {
                options: {
                    filename: `custom/${getCurrentChatId()}`,
                    cache: false, // evaluate only once, no caching required
                },
                sandbox,
            }
        );
    } catch(error) {
        reportPromptTemplateError(error, {
            phase: 'custom_generate',
            where: `custom #${generationId}`,
        });
        console.error('[Prompt Template] Error processing custom generate:', error);
        throw error;
    } finally {
        sandbox?.destroy();
    }
    
    if (newContent != null) {
        data.message = newContent;
    }

    const end = Date.now() - start;
    console.log(`[Prompt Template] processing #${generationId} custom generate in ${end}ms`);
}

async function handleSwipeDeleted(event: number | { messageId: number; swipeId: number }, legacyId?: number) {
    if (!settings.enabled) return;
    const messageId = typeof event === 'number' ? event : event.messageId;
    const swipeId = typeof event === 'number' ? legacyId : event.swipeId;
    if (swipeId == null || !Number.isInteger(swipeId) || swipeId < 0) return;
    const message = chat[messageId] as Message;
    // Tavern Helper may already have removed this swipe's shared variables.
    if (Array.isArray(message?.variables) && message.variables.length > (message.swipes?.length ?? 0))
        message.variables.splice(swipeId, 1);
    message?.variables_initialized?.splice(swipeId, 1);
    message?.is_ejs_processed?.splice(swipeId, 1);
}

const MESSAGE_RENDER_EVENTS = [
    event_types.MESSAGE_UPDATED,
    event_types.MESSAGE_SWIPED,
    // event_types.CHARACTER_MESSAGE_RENDERED,
    event_types.USER_MESSAGE_RENDERED,
    // event_types.MESSAGE_DELETED,
];

const MESSAGE_CREATED = [
    event_types.MESSAGE_SENT,
    event_types.MESSAGE_RECEIVED,
    event_types.MESSAGE_SWIPED,
];

export async function init() {
    eventSource.makeLast(event_types.CHAT_CHANGED, handlePreloadWorldInfo);
    eventSource.on(event_types.GENERATION_AFTER_COMMANDS, handleFilterInstall);
    eventSource.on(event_types.WORLDINFO_UPDATED, handleRefreshWorldInfo);
    eventSource.on(event_types.GENERATION_AFTER_COMMANDS, handleGenerateBefore);
    eventSource.on(event_types.GENERATE_AFTER_DATA, handleGenerateAfter);
    eventSource.on(event_types.CHAT_COMPLETION_SETTINGS_READY, handleChatCompletionReady);
    MESSAGE_RENDER_EVENTS.forEach(e => eventSource.on(e, handleMessageRender));
    eventSource.on(event_types.WORLDINFO_ENTRIES_LOADED, handleWorldInfoLoaded);
    MESSAGE_CREATED.forEach(e => eventSource.on(e, handleMessageCreated));

    // REQUIRED BY: https://discord.com/channels/1291925535324110879/1374352724245614662/1418480720682287197
    eventSource.makeFirst(event_types.CHARACTER_MESSAGE_RENDERED, handleMessageRender);

    // compatible with https://github.com/N0VI028/JS-Slash-Runner/blob/b07d3e78ce75b541ce0ead3ba3c92acbb99ad59e/src/function/generate/responseGenerator.ts#L156
    eventSource.on('js_generation_before_end', handleCustomGenerated);

    eventSource.on(event_types.MESSAGE_SWIPE_DELETED, handleSwipeDeleted);
}

export async function exit() {
    eventSource.removeListener(event_types.CHAT_CHANGED, handlePreloadWorldInfo);
    eventSource.removeListener(event_types.WORLDINFO_UPDATED, handleRefreshWorldInfo);
    eventSource.removeListener(event_types.GENERATION_AFTER_COMMANDS, handleGenerateBefore);
    eventSource.removeListener(event_types.GENERATE_AFTER_DATA, handleGenerateAfter);
    eventSource.removeListener(event_types.CHAT_COMPLETION_SETTINGS_READY, handleChatCompletionReady);
    MESSAGE_RENDER_EVENTS.forEach(e => eventSource.removeListener(e, handleMessageRender));
    eventSource.removeListener(event_types.WORLDINFO_ENTRIES_LOADED, handleWorldInfoLoaded);
    MESSAGE_CREATED.forEach(e => eventSource.removeListener(e, handleMessageCreated));
    eventSource.removeListener(event_types.CHARACTER_MESSAGE_RENDERED, handleMessageRender);
    eventSource.removeListener(event_types.MESSAGE_SWIPE_DELETED, handleSwipeDeleted);
}
