<template>
    <div class="character-panel" :class="{ 'is-motion-paused': characterPaused }">
        <img
            class="character-image"
            :class="[`emotion-${effectiveEmotion}`, { speaking, 'is-faded': stageReady }]"
            :src="imageSrc"
            alt="遐蝶"
            draggable="false"
        />

        <Transition name="stage-loader">
            <div
                v-if="!stageReady && !stageFailed"
                class="stage-loading"
                role="status"
                aria-live="polite"
            >
                <span class="stage-loading-ring" aria-hidden="true"></span>
                <span>正在唤醒角色…</span>
            </div>
        </Transition>

        <!--
            3D 舞台盖在立绘上。模型加载好之前（33MB，第一次要几秒）立绘还看得见，
            加载好之后立绘淡出；加载失败就一直用立绘，不白屏。
        -->
        <div class="character-stage-layer" :class="{ 'is-ready': stageReady }">
            <CharacterStage
                :emotion="effectiveEmotion"
                :speaking="speaking"
                :mouth="mouth"
                :paused="stagePaused"
                @ready="onStageReady"
                @failed="onStageFailed"
                @interact="onCharacterInteraction"
            />
        </div>

        <button
            class="character-motion-toggle"
            type="button"
            :aria-label="characterPaused ? '继续角色动画' : '暂停角色动画'"
            :aria-pressed="characterPaused"
            :title="characterPaused ? '继续角色动画' : '暂停角色动画'"
            @click="characterPaused = !characterPaused"
        >
            <span
                class="character-motion-glyph"
                :class="{ paused: characterPaused }"
                aria-hidden="true"
            ></span>
        </button>
    </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";

import characterSrc from "@/assets/xiadie.png";
import CharacterStage from "@/components/character/CharacterStage.vue";
import {
    interactionDuration,
    interactionEmotion,
    type CharacterInteraction,
} from "@/components/character/interactions";
import type { MouthSignal } from "@/composables/useTts";
import type { Emotion } from "@/types/protocol";

const props = defineProps<{
    speaking: boolean;
    emotion: Emotion;
    /** useTts 的实时口型信号，直接透给 3D 舞台 */
    mouth: MouthSignal;
    /** 被全屏界面（意识海）遮挡时暂停渲染循环，别在背后空烧 GPU */
    suspended?: boolean;
}>();

/** 3D 模型就位前，面板上顶的是这张立绘 */
const stageReady = ref(false);
const stageFailed = ref(false);
const characterPaused = ref(
    typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches,
);
const localEmotion = ref<Emotion | null>(null);
let reactionTimer: ReturnType<typeof setTimeout> | null = null;

const effectiveEmotion = computed(() => localEmotion.value ?? props.emotion);
const stagePaused = computed(() => characterPaused.value || props.suspended === true);

function clearReactionTimer() {
    if (reactionTimer !== null) {
        clearTimeout(reactionTimer);
        reactionTimer = null;
    }
}

function onCharacterInteraction(interaction: CharacterInteraction): void {
    const reaction = interactionEmotion(interaction);
    clearReactionTimer();
    if (!reaction) {
        localEmotion.value = null;
        return;
    }

    localEmotion.value = reaction;
    reactionTimer = setTimeout(() => {
        localEmotion.value = null;
        reactionTimer = null;
    }, interactionDuration(interaction));
}

watch(
    () => props.emotion,
    () => {
        clearReactionTimer();
        localEmotion.value = null;
    },
);

onBeforeUnmount(clearReactionTimer);

function onStageFailed(reason: string): void {
    stageReady.value = false;
    stageFailed.value = true;
    console.warn("[角色] 3D 渲染回退到立绘：", reason);
}

function onStageReady(): void {
    stageFailed.value = false;
    stageReady.value = true;
}

/**
 * 立绘路径。
 *
 * 这里走 Vite 的资源导入而不是写 "image/xiadie.png"：
 * 后者要求 public/image/ 下真有那个文件，之前 public/ 里只剩 Live2D 模型目录，
 * 于是立绘一直 404。导入的写法由构建器给出带 hash 的 URL，dev 和打包后都稳。
 *
 * 现在只有一张图（800×1279 竖构图），所有情绪共用；情绪差异暂时靠 CSS 滤镜。
 * 补图后把大图放 public/image/character/ 再改成映射更合适（不塞进 bundle）：
 *   happy: "image/character/happy.png",
 *   sad:   "image/character/sad.png",
 *   ...
 */
const EMOTION_IMAGE: Record<Emotion, string> = {
    neutral: characterSrc,
    happy: characterSrc,
    sad: characterSrc,
    surprised: characterSrc,
    shy: characterSrc,
    thinking: characterSrc,
    angry: characterSrc,
};

const imageSrc = computed(() => EMOTION_IMAGE[props.emotion]);
</script>

<style scoped>
.character-panel {
    position: relative;
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
}

/* 舞台铺满整个面板，浮在立绘上面 */
.character-stage-layer {
    position: absolute;
    inset: 0;
    opacity: 0;
    pointer-events: none;
    transition: opacity 480ms ease;
}

.character-stage-layer.is-ready {
    opacity: 1;
    pointer-events: auto;
    transition-delay: 60ms;
}

.character-motion-toggle {
    position: absolute;
    right: 18px;
    bottom: 18px;
    z-index: 4;
    display: grid;
    width: 30px;
    height: 30px;
    padding: 0;
    border: 1px solid rgba(196, 181, 253, 0.18);
    border-radius: 50%;
    place-items: center;
    background: rgba(25, 18, 42, 0.42);
    color: rgba(226, 218, 248, 0.58);
    cursor: pointer;
    opacity: 0.38;
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    transition:
        opacity 160ms ease,
        color 160ms ease,
        background 160ms ease,
        border-color 160ms ease;
}

.character-panel:hover .character-motion-toggle,
.character-motion-toggle:focus-visible {
    opacity: 1;
}

.character-motion-toggle:hover {
    color: #f0eaff;
    border-color: rgba(196, 181, 253, 0.42);
    background: rgba(58, 45, 88, 0.72);
}

.character-motion-glyph {
    position: relative;
    width: 10px;
    height: 11px;
}

.character-motion-glyph::before,
.character-motion-glyph::after {
    content: "";
    position: absolute;
    top: 1px;
    bottom: 1px;
    width: 2px;
    border-radius: 1px;
    background: currentColor;
}

.character-motion-glyph::before {
    left: 2px;
}

.character-motion-glyph::after {
    right: 2px;
}

.character-motion-glyph.paused {
    width: 0;
    height: 0;
    margin-left: 2px;
    border-top: 5px solid transparent;
    border-bottom: 5px solid transparent;
    border-left: 8px solid currentColor;
}

.character-motion-glyph.paused::before,
.character-motion-glyph.paused::after {
    content: none;
}

.character-panel.is-motion-paused .character-image,
.character-panel.is-motion-paused .stage-loading-ring {
    animation-play-state: paused;
}

.character-image {
    /* 圆形取景。
       立绘是 800×1279 的不透明竖构图，铺在页面上就是一块硬边照片；
       裁成正方形再切圆，正好把头和肩收进圆里，边缘也不再是直角的。
       cover 保证填满圆且不变形，top center 让脸留在画面里。 */
    width: min(94%, 440px);
    aspect-ratio: 1 / 1;
    object-fit: cover;
    object-position: top center;
    border-radius: 50%;
    border: 1px solid rgba(167, 139, 250, 0.22);
    box-shadow: 0 0 44px rgba(120, 80, 200, 0.28);

    user-select: none;
    -webkit-user-drag: none;

    animation: breathe 4s ease-in-out infinite;
    transform-origin: center center;
    will-change: transform, filter;
    filter: drop-shadow(0 12px 40px rgba(120, 80, 200, 0.35))
        drop-shadow(0 4px 16px rgba(0, 0, 0, 0.5));
    transition:
        filter 0.6s ease,
        opacity 0.5s ease;
}

/* 3D 模型接上之后立绘退场（留在 DOM 里，万一渲染出问题还能马上露回来） */
.character-image.is-faded {
    opacity: 0;
    pointer-events: none;
}

.stage-loading {
    position: absolute;
    left: 50%;
    bottom: 34px;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 7px 12px;
    border: 1px solid rgba(196, 181, 253, 0.2);
    border-radius: 999px;
    background: rgba(25, 18, 42, 0.56);
    color: rgba(226, 218, 248, 0.76);
    font-size: 11px;
    letter-spacing: 0.4px;
    pointer-events: none;
    transform: translateX(-50%);
    box-shadow:
        inset 0 1px 0 rgba(255, 255, 255, 0.08),
        0 8px 24px rgba(0, 0, 0, 0.22);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
}

.stage-loading-ring {
    width: 13px;
    height: 13px;
    border: 2px solid rgba(196, 181, 253, 0.18);
    border-top-color: #c4b5fd;
    border-radius: 50%;
    animation: stage-loader-ring 0.9s linear infinite;
}

.stage-loader-enter-active,
.stage-loader-leave-active {
    transition:
        opacity 180ms ease,
        transform 220ms ease;
}

.stage-loader-enter-from,
.stage-loader-leave-to {
    opacity: 0;
    transform: translate(-50%, 6px) scale(0.98);
}

@keyframes stage-loader-ring {
    to {
        transform: rotate(360deg);
    }
}

/* ---------- 情绪：CSS 滤镜 ---------- */

/* neutral：默认 */

/* happy：暖色 + 提亮 + 提饱和 */
.character-image.emotion-happy {
    filter: drop-shadow(0 12px 44px rgba(255, 200, 140, 0.4))
        drop-shadow(0 4px 16px rgba(0, 0, 0, 0.5)) brightness(1.08) saturate(1.2) hue-rotate(-8deg);
}

/* sad：降饱和 + 变暗 + 冷色 */
.character-image.emotion-sad {
    filter: drop-shadow(0 12px 40px rgba(80, 100, 180, 0.4))
        drop-shadow(0 4px 16px rgba(0, 0, 0, 0.5)) brightness(0.85) saturate(0.55) hue-rotate(15deg);
}

/* surprised：提亮 + 强光晕 */
.character-image.emotion-surprised {
    filter: drop-shadow(0 12px 52px rgba(200, 180, 255, 0.65))
        drop-shadow(0 4px 16px rgba(0, 0, 0, 0.5)) brightness(1.12) saturate(1.1);
}

/* shy：暖粉 + 微降饱和 */
.character-image.emotion-shy {
    filter: drop-shadow(0 12px 44px rgba(255, 170, 200, 0.5))
        drop-shadow(0 4px 16px rgba(0, 0, 0, 0.5)) brightness(1.05) saturate(1.15)
        hue-rotate(-15deg);
}

/* thinking：降亮 + 降饱和 + 冷调 */
.character-image.emotion-thinking {
    filter: drop-shadow(0 12px 40px rgba(120, 130, 180, 0.4))
        drop-shadow(0 4px 16px rgba(0, 0, 0, 0.5)) brightness(0.92) saturate(0.75) hue-rotate(8deg);
}

/* angry：偏红 + 提饱和 */
.character-image.emotion-angry {
    filter: drop-shadow(0 12px 44px rgba(220, 80, 80, 0.5))
        drop-shadow(0 4px 16px rgba(0, 0, 0, 0.5)) brightness(1.02) saturate(1.3) hue-rotate(10deg);
}

/* speaking 叠加：只加动画，不动 filter，保留情绪滤镜 */
.character-image.speaking {
    animation: speaking 1.2s ease-in-out infinite;
}

@keyframes breathe {
    0%,
    100% {
        transform: scale(1) translateY(0);
    }
    50% {
        transform: scale(1.015) translateY(-4px);
    }
}

@keyframes speaking {
    0%,
    100% {
        transform: scale(1.02) translateY(0);
    }
    50% {
        transform: scale(1.045) translateY(-8px);
    }
}
</style>
