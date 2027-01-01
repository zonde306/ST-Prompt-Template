import { evalTemplate, prepareContext, getSyntaxErrorInfo, SharedDefines, compileTemplate } from '../function/ejs';
import { createInjectionSession } from '../function/inject';
import { STATE } from '../function/variables';
import { applySettings, loadSettings, settings } from './ui';
import { precacheVariables, checkAndSave } from '../function/variables';
import { handlePreloadWorldInfo } from './handler';
import { getCurrentChatId } from '../../../../../../script.js';
import { parseJSON, jsonPatch } from '../function/json-patch';
import { createFinalization } from '../3rdparty/vm-browserify';
import { clearErrorListeners, onError } from './errors';

export async function init() {
    // @ts-expect-error
    globalThis.EjsTemplate = {
        evalTemplate: async(
            code : string,
            context : Record<string, unknown> | null = null,
            options: Record<string, unknown> = {}) => {
            STATE.isDryRun = false;
            context = context ?? await prepareContext();
            return await evalTemplate(code, context, { logging: false, options });
        },
        prepareContext: async(
            context : Record<string, unknown> = {},
            end : number = -1) => {
            return await prepareContext(end, context);
        },
        getSyntaxErrorInfo,
        setFeatures: (features: Record<string, boolean>) => {
            applySettings(features);
        },
        allVariables: precacheVariables,
        saveVariables: checkAndSave,
        resetFeatures: () => loadSettings(true),
        get defines() {
            return SharedDefines;
        },
        refreshWorldInfo: async() => await handlePreloadWorldInfo(getCurrentChatId(), true),
        get initialVariables() {
            return STATE.initialVariables;
        },
        parseJSON,
        jsonPatch,
        getFeatures: () => {
            return { ...settings };
        },
        compileTemplate,
        createInjectionSession,
        onError,
        finalization: createFinalization(),
    };
}

export async function exit() {
    clearErrorListeners();
    // @ts-expect-error
    delete globalThis.EjsTemplate;
}
