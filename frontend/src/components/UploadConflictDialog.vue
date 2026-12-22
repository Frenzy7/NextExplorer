<script setup>
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import ModalDialog from '@/components/ModalDialog.vue';
import { useUploadConflictPrompt } from '@/composables/useUploadConflictPrompt';
import { formatBytes, formatLocalDateTime } from '@/utils';

const { question, answer, cancel } = useUploadConflictPrompt();
const { t } = useI18n();

const applyToAll = ref(false);
watch(question, () => {
  applyToAll.value = false;
});

const isFolder = computed(() => question.value?.kind === 'folder');
const canReplace = computed(() => question.value?.canReplace !== false);

const describe = (entry) =>
  [
    Number.isFinite(entry?.size) ? formatBytes(entry.size) : '',
    entry?.modified ? formatLocalDateTime(entry.modified) : '',
  ]
    .filter(Boolean)
    .join(' · ');

const choose = (choice) => answer(choice, applyToAll.value);

const plainButton =
  'rounded-md border border-zinc-300 px-4 py-2 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-zinc-600 dark:text-zinc-300 dark:hover:bg-zinc-700';
const mainButton =
  'rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200';
</script>

<template>
  <ModalDialog :model-value="Boolean(question)" @update:model-value="(open) => !open && cancel()">
    <template #title>
      {{ isFolder ? t('uploadConflict.folderTitle') : t('uploadConflict.fileTitle') }}
    </template>

    <template v-if="question">
      <p class="mb-4 text-base break-words text-zinc-700 dark:text-zinc-200">
        {{
          isFolder
            ? t('uploadConflict.folderBody', { name: question.name })
            : t('uploadConflict.fileBody', { name: question.name })
        }}
      </p>

      <dl v-if="!isFolder" class="mb-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt class="text-zinc-500 dark:text-zinc-400">{{ t('uploadConflict.existing') }}</dt>
        <dd>{{ describe(question.existing) }}</dd>
        <dt class="text-zinc-500 dark:text-zinc-400">{{ t('uploadConflict.incoming') }}</dt>
        <dd>{{ describe(question.incoming) }}</dd>
      </dl>

      <p class="text-zinc-500 dark:text-zinc-400">
        <template v-if="isFolder">{{ t('uploadConflict.mergeHint') }}</template>
        <template v-else-if="canReplace">{{ t('uploadConflict.replaceHint') }}</template>
        <template v-else>{{ t('uploadConflict.cannotReplace') }}</template>
      </p>

      <label v-if="question.remaining > 0" class="mt-4 flex items-center gap-2">
        <input v-model="applyToAll" type="checkbox" data-test="apply-to-all" />
        {{ t('uploadConflict.applyToAll', { count: question.remaining }) }}
      </label>
    </template>

    <template #footer>
      <div class="flex flex-wrap justify-end gap-3">
        <button type="button" :class="plainButton" data-test="cancel" @click="cancel">
          {{ t('uploadConflict.cancelUpload') }}
        </button>
        <button
          v-if="!isFolder"
          type="button"
          :class="plainButton"
          data-test="skip"
          @click="choose('skip')"
        >
          {{ t('uploadConflict.skip') }}
        </button>
        <button
          type="button"
          :class="plainButton"
          data-test="keep-both"
          @click="choose('keepBoth')"
        >
          {{ t('uploadConflict.keepBoth') }}
        </button>
        <button
          v-if="isFolder"
          type="button"
          :class="mainButton"
          data-test="merge"
          @click="choose('merge')"
        >
          {{ t('uploadConflict.merge') }}
        </button>
        <button
          v-else-if="canReplace"
          type="button"
          :class="mainButton"
          data-test="replace"
          @click="choose('replace')"
        >
          {{ t('uploadConflict.replace') }}
        </button>
      </div>
    </template>
  </ModalDialog>
</template>
