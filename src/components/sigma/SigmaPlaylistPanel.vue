<template>
  <div
    ref="panelRef"
    class="sigma-playlist-panel"
    :class="{ 'is-dragging': !!draggingKey }"
    @click.capture="onClickCapture"
    @dragstart.prevent
  >
    <div ref="trackRef" class="sigma-playlist-track">
      <TransitionGroup name="sigma-playlist-list">
        <button
          v-for="item in displayItems"
          :key="item.key"
          type="button"
          class="sigma-playlist-item"
          :class="{
            active: item.key === selectedKey,
            'is-drag-source': draggingKey === item.key
          }"
          :data-key="item.key"
          :title="item.name"
          @click="onSelect(item)"
          @pointerenter="hoveredKey = item.key"
          @pointerleave="hoveredKey = ''"
          @pointerdown="onItemPointerDown(item, $event)"
        >
          <SigmaText
            :text="item.name"
            :size="13"
            fluid
            truncate
            align="center"
            :alpha="draggingKey === item.key ? 0.28 : (item.key === selectedKey || item.key === hoveredKey ? 1 : 0.55)"
          />
        </button>
      </TransitionGroup>
      <div
        v-if="indicatorTop !== null"
        class="sigma-drop-indicator"
        :style="{ top: indicatorTop + 'px' }"
        aria-hidden="true"
      ></div>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { getUserPlaylists } from '../../services/api/library.js';
import { useAuthStore } from '../../stores/auth.js';
import {
  buildPlaylistSidebarItems,
  computeDropSlot,
  isDraggablePlaylistItem,
  reorderPlaylistKeys
} from '../../utils/playlistSidebar.js';
import SigmaText from './SigmaText.vue';

const emit = defineEmits(['select']);

const props = defineProps({
  temporaryPlaylist: { type: Object, default: null }
});

const auth = useAuthStore();
const remotePlaylists = ref([]);
const selectedKey = ref('daily');
const hoveredKey = ref('');

// ===== 拖拽排序（移动 >= 5px 触发，白色插入线指示落点；仅歌单条目；顺序存 localStorage）=====
const ORDER_STORAGE_KEY = 'sigmaPlaylistOrder';
const DRAG_THRESHOLD_PX = 5;
const DRAG_CLICK_SUPPRESS_MS = 250;
const panelRef = ref(null);
const trackRef = ref(null);
const draggingKey = ref('');
const indicatorTop = ref(null);
let dragEndedAt = 0;
let dragCleanup = null;

const loadSavedOrder = () => {
  try {
    const value = JSON.parse(localStorage.getItem(ORDER_STORAGE_KEY) || '[]');
    return Array.isArray(value) ? value.map(String) : [];
  } catch {
    return [];
  }
};

const persistOrder = () => {
  try {
    localStorage.setItem(ORDER_STORAGE_KEY, JSON.stringify(savedOrder.value));
  } catch {
    /* ignore */
  }
};

const savedOrder = ref(loadSavedOrder());

const draggableKeys = () => displayItems.value
  .filter(isDraggablePlaylistItem)
  .map((item) => item.key);

const updateDropIndicator = (dragKey, clientY) => {
  const track = trackRef.value;
  if (!track) return null;
  const keys = draggableKeys();
  const fromIdx = keys.indexOf(dragKey);
  const els = keys
    .map((key) => track.querySelector(`[data-key="${CSS.escape(key)}"]`))
    .filter(Boolean);
  if (fromIdx < 0 || !els.length) {
    indicatorTop.value = null;
    return null;
  }
  const slot = computeDropSlot(els.map((el) => el.getBoundingClientRect()), clientY);
  if (slot === fromIdx || slot === fromIdx + 1) {
    indicatorTop.value = null;
    return slot;
  }
  if (slot < els.length) {
    indicatorTop.value = els[slot].offsetTop - 1;
  } else {
    const lastEl = els[els.length - 1];
    indicatorTop.value = lastEl.offsetTop + lastEl.offsetHeight + 1;
  }
  return slot;
};

const onItemPointerDown = (item, event) => {
  // 固定入口（猜你喜欢/每日推荐/登录）与临时歌单不参与拖动
  if (!isDraggablePlaylistItem(item)) return;
  if (event.pointerType === 'mouse' && event.button !== 0) return;

  dragCleanup?.();

  const targetEl = event.currentTarget;
  const session = {
    key: item.key,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    active: false,
    dropSlot: null
  };

  const resetVisuals = () => {
    draggingKey.value = '';
    indicatorTop.value = null;
  };

  const cleanup = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('blur', onCancel);
    try {
      if (targetEl?.hasPointerCapture?.(session.pointerId)) {
        targetEl.releasePointerCapture(session.pointerId);
      }
    } catch {
      /* ignore */
    }
    if (dragCleanup === cleanup) dragCleanup = null;
  };

  const onMove = (e) => {
    if (e.pointerId !== session.pointerId) return;
    if (!session.active) {
      if (Math.hypot(e.clientX - session.startX, e.clientY - session.startY) < DRAG_THRESHOLD_PX) return;
      session.active = true;
      draggingKey.value = session.key;
      try {
        targetEl?.setPointerCapture?.(session.pointerId);
      } catch {
        /* ignore */
      }
    }
    session.dropSlot = updateDropIndicator(session.key, e.clientY);
  };

  const onUp = (e) => {
    if (e.pointerId !== session.pointerId) return;
    const wasActive = session.active;
    const slot = session.dropSlot;
    cleanup();
    resetVisuals();
    if (!wasActive) return;

    dragEndedAt = performance.now();
    const { keys: nextKeys, changed } = reorderPlaylistKeys(draggableKeys(), session.key, slot);
    if (changed) {
      savedOrder.value = nextKeys;
      persistOrder();
    }
  };

  const onCancel = () => {
    if (session.active) dragEndedAt = performance.now();
    cleanup();
    resetVisuals();
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
  window.addEventListener('blur', onCancel);
  dragCleanup = cleanup;
};

// 拖动结束后的 click 会误选中拖过的歌单：短暂抑制
const onClickCapture = (event) => {
  if (draggingKey.value || performance.now() - dragEndedAt < DRAG_CLICK_SUPPRESS_MS) {
    event.stopPropagation();
    event.preventDefault();
  }
};

onBeforeUnmount(() => {
  if (dragCleanup) dragCleanup();
});

const loadUserPlaylists = async () => {
  if (!auth.isAuthenticated) {
    remotePlaylists.value = [];
    return;
  }
  try {
    remotePlaylists.value = await getUserPlaylists();
  } catch (error) {
    remotePlaylists.value = [];
    console.warn('[SigmaPlaylistPanel] 用户歌单载入失败:', error?.message || error);
  }
};

onMounted(loadUserPlaylists);
watch(() => auth.isAuthenticated, loadUserPlaylists);

const items = computed(() => buildPlaylistSidebarItems(remotePlaylists.value, {
  authenticated: auth.isAuthenticated,
  ready: auth.ready,
  savedOrder: savedOrder.value
}));

const temporaryItem = computed(() => {
  const playlist = props.temporaryPlaylist;
  if (!playlist?.id) return null;
  return {
    key: 'temp-playlist',
    type: 'playlist',
    id: playlist.id,
    idType: playlist.idType,
    listId: playlist.listId,
    name: playlist.name || '歌单',
    temporary: true
  };
});

const displayItems = computed(() => (
  temporaryItem.value ? [temporaryItem.value, ...items.value] : items.value
));

watch(() => props.temporaryPlaylist, (value) => {
  if (value?.id) {
    selectedKey.value = 'temp-playlist';
  } else if (selectedKey.value === 'temp-playlist') {
    selectedKey.value = '';
  }
}, { immediate: true });

const onSelect = (item) => {
  if (performance.now() - dragEndedAt < DRAG_CLICK_SUPPRESS_MS) return;
  selectedKey.value = item.key;
  emit('select', item);
};
</script>

<style scoped>
.sigma-playlist-panel {
  position: absolute;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 4px 8px 150px;
}

.sigma-playlist-panel::-webkit-scrollbar {
  width: 3px;
}

.sigma-playlist-panel::-webkit-scrollbar-thumb {
  background: rgba(254, 254, 254, 0.18);
}

.sigma-playlist-item {
  display: block;
  width: 100%;
  padding: 7px 10px;
  margin-bottom: 2px;
  border: none;
  background: transparent;
  color: rgba(254, 254, 254, 0.55);
  font-family: 'SigmaLight', sans-serif;
  font-size: 13px;
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
  outline: none;
  -webkit-tap-highlight-color: transparent;
  transition: color 0.15s ease, transform 0.16s ease, box-shadow 0.16s ease;
}

.sigma-playlist-item:focus {
  outline: none;
}

.sigma-playlist-item:hover {
  background: transparent;
  color: #fefefe;
}

.sigma-playlist-item.active {
  background: transparent;
  color: #fefefe;
}

.sigma-playlist-track {
  position: relative;
}

.sigma-playlist-item.is-drag-source {
  cursor: grabbing;
}

.sigma-playlist-list-move {
  transition: transform 0.2s cubic-bezier(0.22, 1, 0.36, 1);
}

.sigma-drop-indicator {
  position: absolute;
  left: 26px;
  right: 26px;
  height: 1.5px;
  background: rgba(254, 254, 254, 0.92);
  border-radius: 1px;
  box-shadow: 0 0 6px rgba(254, 254, 254, 0.45);
  transform: translateY(-50%);
  pointer-events: none;
  z-index: 3;
}

.sigma-drop-indicator::before,
.sigma-drop-indicator::after {
  content: '';
  position: absolute;
  top: 50%;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: #fefefe;
  transform: translateY(-50%);
}

.sigma-drop-indicator::before {
  left: -2px;
}

.sigma-drop-indicator::after {
  right: -2px;
}

.sigma-playlist-panel.is-dragging {
  user-select: none;
  cursor: grabbing;
}
</style>
