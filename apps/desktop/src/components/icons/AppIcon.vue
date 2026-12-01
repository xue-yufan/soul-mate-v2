<template>
    <svg
        class="app-icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
    >
        <!-- 喇叭：说话中 -->
        <template v-if="name === 'sound'">
            <path d="M4 9.4h3.3L11.6 6v12L7.3 14.6H4z" />
            <path d="M15 9.3a4.3 4.3 0 0 1 0 5.4" />
            <path d="M17.6 6.9a7.7 7.7 0 0 1 0 10.2" />
        </template>

        <!-- 喇叭：静音 -->
        <template v-else-if="name === 'mute'">
            <path d="M4 9.4h3.3L11.6 6v12L7.3 14.6H4z" />
            <path d="M15.4 10.2l4 3.6" />
            <path d="M19.4 10.2l-4 3.6" />
        </template>

        <!-- 书：摊开的一本，比 📚 那种彩色方块emoji 跟线性图标更搭 -->
        <template v-else-if="name === 'book'">
            <path d="M12 7.7v11.5" />
            <path
                d="M12 7.7C10.7 6.4 8.8 5.7 6.6 5.7c-.8 0-1.6.1-2.3.3v11.4c.7-.2 1.5-.3 2.3-.3 2.2 0 4.1.7 5.4 2"
            />
            <path
                d="M12 7.7c1.3-1.3 3.2-2 5.4-2 .8 0 1.6.1 2.3.3v11.4c-.7-.2-1.5-.3-2.3-.3-2.2 0-4.1.7-5.4 2"
            />
        </template>

        <!-- 齿轮：一圈轮齿 + 中间轴孔 -->
        <template v-else-if="name === 'gear'">
            <circle cx="12" cy="12" r="4.2" />
            <path d="M18 12h2.2" />
            <path d="M3.8 12H6" />
            <path d="M12 18v2.2" />
            <path d="M12 3.8V6" />
            <path d="M16.24 16.24l1.56 1.56" />
            <path d="M6.2 6.2l1.56 1.56" />
            <path d="M16.24 7.76l1.56-1.56" />
            <path d="M6.2 17.8l1.56-1.56" />
        </template>

        <!-- 摄像头：机身 + 镜头 + 录制状态点 -->
        <template v-else-if="name === 'camera'">
            <rect x="3" y="7" width="13" height="11" rx="2.5" />
            <path d="M16 11l4.4-2.2v7.4L16 14" />
            <circle cx="9.5" cy="12.5" r="2.5" />
            <circle cx="5.5" cy="9.5" r="0.7" fill="currentColor" stroke="none" />
        </template>

        <!-- 麦克风：本地语音输入 -->
        <template v-else-if="name === 'microphone'">
            <rect x="8.4" y="3.5" width="7.2" height="11" rx="3.6" />
            <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0" />
            <path d="M12 18v2.5" />
            <path d="M8.5 20.5h7" />
        </template>

        <!-- 意识海：星点与连接轨迹 -->
        <template v-else-if="name === 'constellation'">
            <circle cx="6" cy="15.5" r="1.5" />
            <circle cx="11.5" cy="6" r="1.7" />
            <circle cx="18.5" cy="12" r="1.4" />
            <circle cx="14.5" cy="18" r="1.2" />
            <path d="M7.2 14.5l3.2-6.8" />
            <path d="M12.7 7.2l4.8 4" />
            <path d="M17.7 13.1l-2.5 3.9" />
        </template>
    </svg>
</template>

<script setup lang="ts">
/**
 * 顶栏那一排图标。
 *
 * 原来是 🔊 / 📚 / ⚙ 混着用：两个是彩色 emoji（各自配色、各自笔触粗细），
 * 而 ⚙ 在 Windows 上会落到符号字体渲染成单色线稿，四个按钮摆一起风格不统一。
 * 换成同一套 24×24 线性图标后，线宽、大小一致，而且是 currentColor ——
 * 悬停/激活变色的时候图标跟着变（emoji 变不了）。
 */
defineProps<{
    name: "sound" | "mute" | "book" | "gear" | "camera" | "microphone" | "constellation";
}>();
</script>

<style scoped>
.app-icon {
    display: block;
    width: 16px;
    height: 16px;
}
</style>
