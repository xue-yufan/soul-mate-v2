<template>
    <div ref="container" class="sea3d-root">
        <div ref="labelLayer" class="sea3d-labels" aria-hidden="true" />
        <div v-if="showDebug" class="sea3d-badge">
            {{ fps }} FPS · {{ nodes.length }} 记忆 · {{ clusters.length }} 主题
        </div>
        <div v-if="contextLost" class="sea3d-lost">
            <strong>星图暂时离线</strong>
            <span>3D 上下文已丢失，关闭意识海再打开即可重连。</span>
        </div>
    </div>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
    ACESFilmicToneMapping,
    AdditiveBlending,
    BackSide,
    BufferGeometry,
    CanvasTexture,
    Color,
    Float32BufferAttribute,
    FogExp2,
    Group,
    LinearFilter,
    Line,
    LineBasicMaterial,
    LineSegments,
    Mesh,
    PerspectiveCamera,
    PlaneGeometry,
    Points,
    PointsMaterial,
    QuadraticBezierCurve3,
    Raycaster,
    Scene,
    ShaderMaterial,
    SphereGeometry,
    Sprite,
    SpriteMaterial,
    SRGBColorSpace,
    Texture,
    Vector2,
    Vector3,
    WebGLRenderer,
} from "three";
import type { Material, Object3D } from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import portraitSrc from "@/assets/xiadie.png";
import type { MemoryGraphCluster, MemoryGraphEdge, MemoryGraphNode } from "@/types/knowledge";
import { buildMemory3DLayout } from "@/utils/memory3dLayout";
import type { Memory3DLayoutNode } from "@/utils/memory3dLayout";
import { memoryTypeColor } from "@/utils/memorySeaTheme";

const props = defineProps<{
    nodes: MemoryGraphNode[];
    edges: MemoryGraphEdge[];
    clusters: MemoryGraphCluster[];
    selectedId: string | null;
    focusedCluster: string | null;
    timelineValue: number;
    showDebug: boolean;
}>();

const emit = defineEmits<{
    (event: "select", id: string): void;
    (event: "select-cluster", id: string): void;
}>();

const container = ref<HTMLDivElement | null>(null);
const labelLayer = ref<HTMLDivElement | null>(null);
const fps = ref(0);
const contextLost = ref(false);

let renderer: WebGLRenderer | null = null;
let scene: Scene | null = null;
let camera: PerspectiveCamera | null = null;
let controls: OrbitControls | null = null;
let composer: EffectComposer | null = null;
let bloomPass: UnrealBloomPass | null = null;
let staticGroup: Group | null = null;
let dynamicGroup: Group | null = null;

let points: Points | null = null;
let clusterPoints: Points | null = null;
let stars: Points | null = null;
let dust: Points | null = null;
let edgeLines: LineSegments | null = null;
let portraitMesh: Mesh | null = null;
let portraitTexture: Texture | null = null;
let portraitMaterial: ShaderMaterial | null = null;
let glowSprite: Sprite | null = null;
let selectionRing: Sprite | null = null;
let pointGeometry: BufferGeometry | null = null;
let clusterGeometry: BufferGeometry | null = null;
let pointMaterial: ShaderMaterial | null = null;
let clusterMaterial: ShaderMaterial | null = null;

let animationFrame = 0;
let resizeObserver: ResizeObserver | null = null;
let intersectionObserver: IntersectionObserver | null = null;
let isVisible = true;
let renderOrder: string[] = [];
let clusterOrder: string[] = [];
let clusterCreatedAt = new Float64Array();
let baseSizes = new Float32Array();
let baseColors = new Float32Array();
let layoutPositions = new Map<string, Memory3DLayoutNode>();
let clusterCenters = new Map<string, { x: number; y: number }>();
let nodeIndexById = new Map<string, number>();
let clusterIndexById = new Map<string, number>();
let nodeTimes = new Float64Array();
let nodeSuccessorTimes = new Float64Array();
let pointSizeAttribute: Float32BufferAttribute | null = null;
let pointColorAttribute: Float32BufferAttribute | null = null;
let pointAlphaAttribute: Float32BufferAttribute | null = null;
let clusterAlphaAttribute: Float32BufferAttribute | null = null;
let frameCount = 0;
let fpsStartedAt = performance.now();
let startedAt = performance.now();
let lastFrameTime = performance.now();
let lastRenderTime = 0;
let degraded = false;
let disposed = false;
let pointerStart: { x: number; y: number } | null = null;
let hoveredId: string | null = null;
let pointerMoveQueued = false;
let lastPointerX = 0;
let lastPointerY = 0;
let labelEls: HTMLElement[] = [];
let labelAccumulator = 0;
let labelDirty = true;
let cameraTween: {
    fromPos: Vector3;
    toPos: Vector3;
    fromTarget: Vector3;
    toTarget: Vector3;
    started: number;
    duration: number;
} | null = null;

const raycaster = new Raycaster();
const pointer = new Vector2();
const reducedMotion =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const pointVertexShader = `
  attribute float size;
  attribute float alpha;
  attribute float aPhase;
  uniform float uTime;
  uniform float uLevel;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vColor = color;
    float twinkle = 0.86 + 0.14 * sin(uTime * 1.15 + aPhase);
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    vAlpha = alpha * uLevel * twinkle;
    gl_PointSize = size * twinkle * (320.0 / max(1.0, -mvPosition.z));
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const pointFragmentShader = `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec2 offset = gl_PointCoord - vec2(0.5);
    float distanceToCenter = length(offset);
    if (distanceToCenter > 0.5) discard;
    float glow = pow(max(0.0, 1.0 - distanceToCenter * 2.0), 1.5);
    float core = smoothstep(0.24, 0.0, distanceToCenter);
    vec3 color = vColor * (0.74 + core * 0.9);
    float alpha = (glow * 0.5 + core * 0.76) * vAlpha;
    if (alpha <= 0.001) discard;
    gl_FragColor = vec4(color, alpha);
  }
`;

const backgroundVertexShader = `
  varying vec3 vDirection;
  void main() {
    vDirection = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const backgroundFragmentShader = `
  varying vec3 vDirection;
  void main() {
    float height = clamp(vDirection.y * 0.5 + 0.5, 0.0, 1.0);
    vec3 bottom = vec3(0.003, 0.001, 0.007);
    vec3 middle = vec3(0.018, 0.006, 0.038);
    vec3 top = vec3(0.010, 0.004, 0.024);
    vec3 color = mix(bottom, middle, smoothstep(0.0, 0.58, height));
    color = mix(color, top, smoothstep(0.58, 1.0, height));
    float glow = pow(max(0.0, dot(normalize(vDirection), vec3(0.0, 0.12, -1.0))), 2.4);
    color += vec3(0.07, 0.025, 0.12) * glow;
    gl_FragColor = vec4(color, 1.0);
  }
`;

const portraitFragmentShader = `
  uniform sampler2D uMap;
  uniform float uTime;
  uniform float uOpacity;
  varying vec2 vUv;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }

  void main() {
    vec2 uv = (vUv - vec2(0.5, 0.4)) * 0.78 + vec2(0.5, 0.4);
    uv.x += sin(uv.y * 13.0 + uTime * 0.32) * 0.0014;
    uv.y += cos(uv.x * 11.0 + uTime * 0.26) * 0.0014;

    vec4 sampled = texture2D(uMap, uv);
    float luminance = dot(sampled.rgb, vec3(0.299, 0.587, 0.114));

    vec2 grid = vec2(320.0, 512.0);
    vec2 cellId = floor(uv * grid);
    vec2 jitter = vec2(hash(cellId), hash(cellId + 17.31)) - 0.5;
    vec2 cell = fract(uv * grid) - 0.5 - jitter * 0.38;
    float radius = 0.2 + luminance * 0.12;
    float dotMask = smoothstep(radius, radius - 0.06, length(cell));

    float phase = hash(cellId) * 6.28318;
    float twinkle = 0.72 + 0.28 * sin(uTime * 1.35 + phase);

    // 用椭圆罩把画面揉进星海，避免出现一张方形照片
    vec2 centered = (vUv - vec2(0.5, 0.5)) * vec2(1.65, 1.2);
    float radial = smoothstep(0.62, 0.18, length(centered));
    float bottomFade = smoothstep(0.0, 0.22, vUv.y);
    float topFade = smoothstep(1.0, 0.78, vUv.y);
    float edge = radial * bottomFade * topFade;

    // 蓝青双色调 + 一点原画色相；高光留给 Bloom 做星尘
    vec3 deep = vec3(0.055, 0.012, 0.075);
    vec3 mid = vec3(0.36, 0.11, 0.48);
    vec3 hot = vec3(0.96, 0.82, 1.0);
    vec3 color = mix(deep, mid, smoothstep(0.05, 0.46, luminance));
    color = mix(color, hot, smoothstep(0.55, 0.95, luminance) * 0.86);
    vec3 art = sampled.rgb * vec3(0.64, 0.46, 0.86);
    color = mix(color, art, 0.55);

    float subject = smoothstep(0.1, 0.55, luminance);
    // 主体保留一层很淡的连续影像，让脸和发丝可辨认；粒子只负责边缘和解体感
    float imageAlpha = edge * uOpacity * (0.2 + subject * 0.36);
    float dotAlpha = dotMask * edge * uOpacity * (0.16 + subject * 0.38) * twinkle;
    float alpha = clamp(imageAlpha + dotAlpha * 0.55, 0.0, 0.88);
    if (alpha < 0.006) discard;
    gl_FragColor = vec4(color, alpha);
  }
`;

function setup(): void {
    const element = container.value;
    if (!element) return;

    ensureLabelPool();
    scene = new Scene();
    scene.fog = new FogExp2(0x0b0716, 0.0045);
    camera = new PerspectiveCamera(50, 1, 0.1, 600);
    camera.position.set(0, 12, 82);
    scene.add(camera);

    try {
        renderer = new WebGLRenderer({
            alpha: false,
            antialias: true,
            powerPreference: "high-performance",
        });
    } catch {
        contextLost.value = true;
        return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.25));
    renderer.setClearColor(0x08040f, 1);
    renderer.outputColorSpace = SRGBColorSpace;
    renderer.toneMapping = ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.82;
    element.prepend(renderer.domElement);
    renderer.domElement.addEventListener("webglcontextlost", onContextLost);
    renderer.domElement.addEventListener("webglcontextrestored", onContextRestored);

    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !reducedMotion;
    controls.dampingFactor = 0.06;
    controls.enablePan = true;
    controls.minDistance = 18;
    controls.maxDistance = 150;
    controls.maxPolarAngle = Math.PI * 0.9;
    controls.minPolarAngle = Math.PI * 0.1;
    controls.target.set(0, 0, 0);
    controls.addEventListener("change", markLabelsDirty);
    controls.update();

    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    renderer.domElement.addEventListener("pointerup", onPointerUp);
    renderer.domElement.addEventListener("pointermove", onPointerMove);
    renderer.domElement.addEventListener("pointerleave", onPointerLeave);
    renderer.domElement.style.cursor = "grab";

    try {
        composer = new EffectComposer(renderer);
        composer.addPass(new RenderPass(scene, camera));
        bloomPass = new UnrealBloomPass(new Vector2(1, 1), 0.32, 0.45, 0.5);
        composer.addPass(bloomPass);
        composer.addPass(new OutputPass());
    } catch {
        composer = null;
        bloomPass = null;
    }

    staticGroup = new Group();
    dynamicGroup = new Group();
    scene.add(staticGroup, dynamicGroup);

    buildStaticLayer();
    buildPortrait();

    resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(element);
    if (typeof IntersectionObserver === "function") {
        intersectionObserver = new IntersectionObserver((entries) => {
            isVisible = entries[0]?.isIntersecting ?? true;
            if (!isVisible) return;
            lastFrameTime = performance.now();
            markLabelsDirty();
        });
        intersectionObserver.observe(element);
    }
    resize();
    rebuild();
    animate();
}

function ensureLabelPool(): void {
    const layer = labelLayer.value;
    if (!layer || labelEls.length > 0) return;
    for (let index = 0; index < 26; index += 1) {
        const element = document.createElement("div");
        element.className = "sea-label";
        element.style.display = "none";
        element.addEventListener("click", (event) => {
            event.stopPropagation();
            const id = element.dataset.id;
            if (!id) return;
            if (element.dataset.kind === "cluster") emit("select-cluster", id);
            else emit("select", id);
        });
        element.addEventListener("pointerenter", () => {
            if (element.dataset.kind === "node") {
                hoveredId = element.dataset.id ?? null;
                updateSelection();
            }
        });
        element.addEventListener("pointerleave", () => {
            if (hoveredId === element.dataset.id) {
                hoveredId = null;
                updateSelection();
            }
        });
        layer.append(element);
        labelEls.push(element);
    }
}

function buildStaticLayer(): void {
    if (!scene || !staticGroup) return;

    const background = new Mesh(
        new SphereGeometry(300, 48, 32),
        new ShaderMaterial({
            side: BackSide,
            depthWrite: false,
            depthTest: false,
            vertexShader: backgroundVertexShader,
            fragmentShader: backgroundFragmentShader,
        }),
    );
    background.renderOrder = -20;
    background.frustumCulled = false;
    staticGroup.add(background);

    const starCount = 1500;
    const starPositions = new Float32Array(starCount * 3);
    const starColors = new Float32Array(starCount * 3);
    for (let index = 0; index < starCount; index += 1) {
        const radius = 90 + Math.random() * 170;
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(2 * Math.random() - 1);
        starPositions[index * 3] = radius * Math.sin(phi) * Math.cos(theta);
        starPositions[index * 3 + 1] = radius * Math.cos(phi) * 0.7;
        starPositions[index * 3 + 2] = radius * Math.sin(phi) * Math.sin(theta);
        const tint = Math.random();
        const color =
            tint > 0.82
                ? new Color(0xe0b6ff)
                : tint > 0.58
                  ? new Color(0xb9a7ff)
                  : new Color(0xf3e9ff);
        starColors[index * 3] = color.r;
        starColors[index * 3 + 1] = color.g;
        starColors[index * 3 + 2] = color.b;
    }
    const starGeometry = new BufferGeometry();
    starGeometry.setAttribute("position", new Float32BufferAttribute(starPositions, 3));
    starGeometry.setAttribute("color", new Float32BufferAttribute(starColors, 3));
    stars = new Points(
        starGeometry,
        new PointsMaterial({
            size: 0.55,
            vertexColors: true,
            transparent: true,
            opacity: 0.72,
            depthWrite: false,
            blending: AdditiveBlending,
            fog: false,
        }),
    );
    stars.renderOrder = -15;
    staticGroup.add(stars);

    const dustCount = 760;
    const dustPositions = new Float32Array(dustCount * 3);
    for (let index = 0; index < dustCount; index += 1) {
        const radius = 8 + Math.random() * 86;
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(2 * Math.random() - 1);
        dustPositions[index * 3] = radius * Math.sin(phi) * Math.cos(theta);
        dustPositions[index * 3 + 1] = radius * Math.cos(phi) * 0.7;
        dustPositions[index * 3 + 2] = radius * Math.sin(phi) * Math.sin(theta);
    }
    const dustGeometry = new BufferGeometry();
    dustGeometry.setAttribute("position", new Float32BufferAttribute(dustPositions, 3));
    dust = new Points(
        dustGeometry,
        new PointsMaterial({
            color: 0xa887d8,
            size: 0.18,
            transparent: true,
            opacity: 0.26,
            depthWrite: false,
            blending: AdditiveBlending,
        }),
    );
    dust.renderOrder = -14;
    staticGroup.add(dust);

    for (const [radius, opacity] of [
        [22, 0.1],
        [34, 0.075],
        [47, 0.05],
    ] as const) {
        const ringPoints: Vector3[] = [];
        for (let index = 0; index <= 160; index += 1) {
            const angle = (index / 160) * Math.PI * 2;
            ringPoints.push(
                new Vector3(Math.cos(angle) * radius, Math.sin(angle) * radius * 0.68, 0),
            );
        }
        const ring = new Line(
            new BufferGeometry().setFromPoints(ringPoints),
            new LineBasicMaterial({
                color: 0x9a7fc4,
                transparent: true,
                opacity,
                depthWrite: false,
                blending: AdditiveBlending,
            }),
        );
        ring.renderOrder = -12;
        staticGroup.add(ring);
    }

    const ringTexture = makeSelectionRingTexture();
    selectionRing = new Sprite(
        new SpriteMaterial({
            map: ringTexture,
            color: 0xe0ccff,
            transparent: true,
            opacity: 0.9,
            depthWrite: false,
            depthTest: false,
            blending: AdditiveBlending,
        }),
    );
    selectionRing.scale.set(6, 6, 1);
    selectionRing.visible = false;
    selectionRing.renderOrder = 6;
    staticGroup.add(selectionRing);
}

function makeSelectionRingTexture(): CanvasTexture {
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 128;
    const context = canvas.getContext("2d");
    if (context) {
        context.strokeStyle = "rgba(230, 205, 255, 0.95)";
        context.lineWidth = 3;
        context.shadowColor = "rgba(170, 130, 255, 0.95)";
        context.shadowBlur = 16;
        context.beginPath();
        context.arc(64, 64, 44, 0, Math.PI * 2);
        context.stroke();
        context.globalAlpha = 0.4;
        context.lineWidth = 9;
        context.stroke();
    }
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    return texture;
}

function makeGlowTexture(): CanvasTexture {
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 256;
    const context = canvas.getContext("2d");
    if (context) {
        const gradient = context.createRadialGradient(128, 128, 0, 128, 128, 128);
        gradient.addColorStop(0, "rgba(200, 140, 255, 0.5)");
        gradient.addColorStop(0.36, "rgba(120, 70, 190, 0.2)");
        gradient.addColorStop(1, "rgba(20, 8, 40, 0)");
        context.fillStyle = gradient;
        context.fillRect(0, 0, 256, 256);
    }
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    return texture;
}

function buildPortrait(): void {
    if (!camera) return;
    const image = new Image();
    image.decoding = "async";
    image.onload = () => {
        if (disposed || !camera) return;
        try {
            portraitTexture = new Texture(image);
            portraitTexture.colorSpace = SRGBColorSpace;
            portraitTexture.minFilter = LinearFilter;
            portraitTexture.magFilter = LinearFilter;
            portraitTexture.generateMipmaps = false;
            portraitTexture.needsUpdate = true;

            portraitMaterial = new ShaderMaterial({
                uniforms: {
                    uMap: { value: portraitTexture },
                    uTime: { value: 0 },
                    uOpacity: { value: 1 },
                },
                vertexShader: `
                    varying vec2 vUv;
                    void main() {
                        vUv = uv;
                        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
                    }
                `,
                fragmentShader: portraitFragmentShader,
                transparent: true,
                depthWrite: false,
                depthTest: true,
            });

            portraitMesh = new Mesh(new PlaneGeometry(38, 60.8), portraitMaterial);
            portraitMesh.position.set(0, 1, -100);
            portraitMesh.frustumCulled = false;
            portraitMesh.renderOrder = 0;
            camera.add(portraitMesh);

            const glowTexture = makeGlowTexture();
            glowSprite = new Sprite(
                new SpriteMaterial({
                    map: glowTexture,
                    color: 0xb07cff,
                    transparent: true,
                    opacity: 0.05,
                    depthWrite: false,
                    depthTest: false,
                    blending: AdditiveBlending,
                    fog: false,
                }),
            );
            glowSprite.scale.set(76, 76, 1);
            glowSprite.position.set(0, 2, -101);
            glowSprite.renderOrder = -1;
            camera.add(glowSprite);
        } catch {
            // 立绘是增强层，失败时保留星图本身
        }
    };
    image.src = portraitSrc;
}

function resize(): void {
    const element = container.value;
    if (!element || !renderer || !camera) return;
    const width = Math.max(1, element.clientWidth);
    const height = Math.max(1, element.clientHeight);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    if (composer) {
        composer.setPixelRatio(renderer.getPixelRatio());
        composer.setSize(width, height);
    }
    markLabelsDirty();
}

function rebuild(): void {
    if (!scene || !camera || !dynamicGroup) return;
    clearDynamic();
    if (props.nodes.length === 0) {
        resetLabels();
        return;
    }

    const element = container.value;
    const layout = buildMemory3DLayout(props.nodes, props.clusters, {
        width: element?.clientWidth,
        height: element?.clientHeight,
    });
    layoutPositions = layout.positions;
    clusterCenters = layout.clusterCenters;
    renderOrder = props.nodes.map((node) => node.id);
    nodeIndexById = new Map(renderOrder.map((id, index) => [id, index]));
    nodeTimes = new Float64Array(props.nodes.length);
    nodeSuccessorTimes = new Float64Array(props.nodes.length);
    const nodeTimeById = new Map<string, number>();
    for (const [index, node] of props.nodes.entries()) {
        const time = Date.parse(node.created_at);
        nodeTimes[index] = Number.isFinite(time) ? time : 0;
        nodeTimeById.set(node.id, nodeTimes[index]!);
    }
    for (const [index, node] of props.nodes.entries()) {
        nodeSuccessorTimes[index] = node.superseded_by
            ? (nodeTimeById.get(node.superseded_by) ?? Number.POSITIVE_INFINITY)
            : Number.POSITIVE_INFINITY;
    }

    const positions = new Float32Array(props.nodes.length * 3);
    baseColors = new Float32Array(props.nodes.length * 3);
    baseSizes = new Float32Array(props.nodes.length);
    const alpha = new Float32Array(props.nodes.length);
    const phases = new Float32Array(props.nodes.length);
    for (const [index, node] of props.nodes.entries()) {
        const position = layout.positions.get(node.id) ?? { x: 0, y: 0, z: 0 };
        positions[index * 3] = position.x;
        positions[index * 3 + 1] = position.y;
        positions[index * 3 + 2] = position.z;
        const color = new Color(memoryTypeColor(node.type));
        if (node.status === "superseded") color.lerp(new Color(0x6f7f90), 0.35);
        baseColors[index * 3] = color.r;
        baseColors[index * 3 + 1] = color.g;
        baseColors[index * 3 + 2] = color.b;
        alpha[index] = node.status === "active" ? 1 : node.status === "superseded" ? 0.34 : 0.18;
        baseSizes[index] = 3 + node.importance * 3 + node.confidence * 1.4;
        phases[index] = stablePhase(node.id);
    }

    pointGeometry = new BufferGeometry();
    pointGeometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
    pointColorAttribute = new Float32BufferAttribute(baseColors, 3);
    pointAlphaAttribute = new Float32BufferAttribute(alpha, 1);
    pointSizeAttribute = new Float32BufferAttribute(baseSizes, 1);
    pointGeometry.setAttribute("color", pointColorAttribute);
    pointGeometry.setAttribute("alpha", pointAlphaAttribute);
    pointGeometry.setAttribute("size", pointSizeAttribute);
    pointGeometry.setAttribute("aPhase", new Float32BufferAttribute(phases, 1));
    pointMaterial = makePointMaterial(1);
    points = new Points(pointGeometry, pointMaterial);
    points.renderOrder = 2;
    dynamicGroup.add(points);

    buildEdges(layout);
    buildClusters(layout);
    updateSelection();
    updateTimeline();
    updateLabels(true);
}

function makePointMaterial(level: number): ShaderMaterial {
    return new ShaderMaterial({
        uniforms: {
            uTime: { value: 0 },
            uLevel: { value: level },
        },
        vertexColors: true,
        vertexShader: pointVertexShader,
        fragmentShader: pointFragmentShader,
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
    });
}

function buildEdges(layout: ReturnType<typeof buildMemory3DLayout>): void {
    if (!dynamicGroup) return;
    const positions: number[] = [];
    const colors: number[] = [];
    for (const edge of props.edges) {
        const source = layout.positions.get(edge.source);
        const target = layout.positions.get(edge.target);
        if (!source || !target) continue;

        const from = new Vector3(source.x, source.y, source.z);
        const to = new Vector3(target.x, target.y, target.z);
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const length = Math.hypot(dx, dy) || 1;
        const bow = Math.min(6, length * 0.18) * (edge.type === "superseded_by" ? 0.55 : 1);
        const control = from
            .clone()
            .add(to)
            .multiplyScalar(0.5)
            .add(new Vector3((-dy / length) * bow, (dx / length) * bow, 3.2));
        const curve = new QuadraticBezierCurve3(from, control, to);
        const curvePoints = curve.getPoints(8);
        const baseColor = edge.type === "superseded_by" ? new Color(0xd2a078) : new Color(0x9a7fc4);
        const intensity = edge.type === "superseded_by" ? 0.95 : 0.78;
        for (let index = 0; index < curvePoints.length - 1; index += 1) {
            const start = curvePoints[index]!;
            const end = curvePoints[index + 1]!;
            positions.push(start.x, start.y, start.z, end.x, end.y, end.z);
            for (let vertex = 0; vertex < 2; vertex += 1) {
                colors.push(
                    baseColor.r * intensity,
                    baseColor.g * intensity,
                    baseColor.b * intensity,
                );
            }
        }
    }
    if (positions.length === 0) return;

    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
    geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
    edgeLines = new LineSegments(
        geometry,
        new LineBasicMaterial({
            vertexColors: true,
            transparent: true,
            opacity: 0.68,
            depthWrite: false,
            blending: AdditiveBlending,
        }),
    );
    edgeLines.renderOrder = 1;
    dynamicGroup.add(edgeLines);
}

function buildClusters(layout: ReturnType<typeof buildMemory3DLayout>): void {
    if (!dynamicGroup) return;
    const clusters = props.clusters.filter((cluster) => layout.clusterCenters.has(cluster.id));
    clusterOrder = clusters.map((cluster) => cluster.id);
    clusterIndexById = new Map(clusterOrder.map((id, index) => [id, index]));
    clusterCreatedAt = new Float64Array(clusters.length);
    const earliestByCluster = new Map<string, number>();
    for (const node of props.nodes) {
        const parsedTime = Date.parse(node.created_at);
        const time = Number.isFinite(parsedTime) ? parsedTime : 0;
        const earliest = earliestByCluster.get(node.cluster_id);
        if (earliest === undefined || time < earliest) {
            earliestByCluster.set(node.cluster_id, time);
        }
    }
    clusterCreatedAt.fill(Number.POSITIVE_INFINITY);
    const positions = new Float32Array(clusters.length * 3);
    const colors = new Float32Array(clusters.length * 3);
    const alpha = new Float32Array(clusters.length);
    const sizes = new Float32Array(clusters.length);
    const phases = new Float32Array(clusters.length);
    for (const [index, cluster] of clusters.entries()) {
        clusterCreatedAt[index] = earliestByCluster.get(cluster.id) ?? 0;
        const center = layout.clusterCenters.get(cluster.id)!;
        positions[index * 3] = center.x;
        positions[index * 3 + 1] = center.y;
        positions[index * 3 + 2] = 0;
        const color = new Color(memoryTypeColor(cluster.type));
        colors[index * 3] = color.r;
        colors[index * 3 + 1] = color.g;
        colors[index * 3 + 2] = color.b;
        alpha[index] = 0.82;
        sizes[index] = 9 + Math.min(10, Math.sqrt(cluster.count) * 2.8);
        phases[index] = stablePhase(cluster.id);
    }
    clusterGeometry = new BufferGeometry();
    clusterGeometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
    clusterGeometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
    clusterAlphaAttribute = new Float32BufferAttribute(alpha, 1);
    clusterGeometry.setAttribute("alpha", clusterAlphaAttribute);
    clusterGeometry.setAttribute("size", new Float32BufferAttribute(sizes, 1));
    clusterGeometry.setAttribute("aPhase", new Float32BufferAttribute(phases, 1));
    clusterMaterial = makePointMaterial(0);
    clusterPoints = new Points(clusterGeometry, clusterMaterial);
    clusterPoints.renderOrder = 3;
    dynamicGroup.add(clusterPoints);
}

function updateSelection(): void {
    if (!pointSizeAttribute || !pointColorAttribute) return;
    const sizes = pointSizeAttribute.array as Float32Array;
    const colors = pointColorAttribute.array as Float32Array;
    sizes.set(baseSizes);
    colors.set(baseColors);
    const selectedIndex = props.selectedId ? (nodeIndexById.get(props.selectedId) ?? -1) : -1;
    if (selectedIndex >= 0) {
        sizes[selectedIndex] = (sizes[selectedIndex] ?? 3) * 2.6;
        colors[selectedIndex * 3] = 1;
        colors[selectedIndex * 3 + 1] = 1;
        colors[selectedIndex * 3 + 2] = 1;
    }
    const hoveredIndex = hoveredId ? (nodeIndexById.get(hoveredId) ?? -1) : -1;
    if (hoveredIndex >= 0 && hoveredIndex !== selectedIndex) {
        sizes[hoveredIndex] = (sizes[hoveredIndex] ?? 3) * 1.7;
        colors[hoveredIndex * 3] = Math.min(1, (colors[hoveredIndex * 3] ?? 0) + 0.35);
        colors[hoveredIndex * 3 + 1] = Math.min(1, (colors[hoveredIndex * 3 + 1] ?? 0) + 0.35);
        colors[hoveredIndex * 3 + 2] = Math.min(1, (colors[hoveredIndex * 3 + 2] ?? 0) + 0.35);
    }
    pointSizeAttribute.needsUpdate = true;
    pointColorAttribute.needsUpdate = true;

    if (selectionRing) {
        const selectedPosition = props.selectedId
            ? layoutPositions.get(props.selectedId)
            : undefined;
        if (selectedPosition) {
            selectionRing.position.set(selectedPosition.x, selectedPosition.y, selectedPosition.z);
            selectionRing.visible = true;
        } else {
            selectionRing.visible = false;
        }
    }
}

function updateTimeline(): void {
    if (pointAlphaAttribute) {
        const alpha = pointAlphaAttribute.array as Float32Array;
        for (const [index, node] of props.nodes.entries()) {
            if ((nodeTimes[index] ?? 0) > props.timelineValue) {
                alpha[index] = 0;
                continue;
            }
            if (node.status === "superseded" && node.superseded_by) {
                alpha[index] =
                    (nodeSuccessorTimes[index] ?? Number.POSITIVE_INFINITY) > props.timelineValue
                        ? 1
                        : 0.34;
            } else {
                alpha[index] = node.status === "active" ? 1 : 0.18;
            }
        }
        pointAlphaAttribute.needsUpdate = true;
    }

    if (clusterAlphaAttribute) {
        const alpha = clusterAlphaAttribute.array as Float32Array;
        for (let index = 0; index < clusterCreatedAt.length; index += 1) {
            alpha[index] = (clusterCreatedAt[index] ?? 0) <= props.timelineValue ? 0.82 : 0;
        }
        clusterAlphaAttribute.needsUpdate = true;
    }
}

function updateLabels(force = false): void {
    const element = container.value;
    if (!element || !camera || labelEls.length === 0) return;
    if (!force && props.nodes.length > 0 && labelAccumulator % 2 !== 0) return;

    const width = element.clientWidth;
    const height = element.clientHeight;
    if (width <= 0 || height <= 0) return;
    const zoomMix = clusterMaterial?.uniforms.uLevel?.value ?? 0;

    type Candidate = {
        kind: "cluster" | "node";
        id: string;
        text: string;
        title: string;
        color: string;
        priority: number;
        x: number;
        y: number;
        z: number;
        selected: boolean;
    };
    const candidates: Candidate[] = [];

    const seenClusterLabels = new Set<string>();
    for (const cluster of props.clusters) {
        const center = clusterCenters.get(cluster.id);
        if (!center) continue;
        const clusterIndex = clusterIndexById.get(cluster.id);
        const createdAt = clusterIndex === undefined ? 0 : (clusterCreatedAt[clusterIndex] ?? 0);
        if (createdAt > props.timelineValue) continue;
        if (seenClusterLabels.has(cluster.label)) continue;
        seenClusterLabels.add(cluster.label);
        candidates.push({
            kind: "cluster",
            id: cluster.id,
            text: cluster.label,
            title: `${cluster.label} · ${cluster.count} 条记忆`,
            color: memoryTypeColor(cluster.type),
            priority:
                80 +
                Math.min(60, cluster.count * 2) +
                zoomMix * 160 +
                (props.focusedCluster === cluster.id ? 420 : 0),
            x: center.x,
            y: center.y,
            z: 0,
            selected: false,
        });
    }

    for (const [nodeIndex, node] of props.nodes.entries()) {
        if ((nodeTimes[nodeIndex] ?? 0) > props.timelineValue) continue;
        const position = layoutPositions.get(node.id);
        if (!position) continue;
        // 默认只显示主题标签；单条记忆标签只在悬停或选中时出现，避免和主题重名
        const revealNodeLabel = props.selectedId === node.id || hoveredId === node.id;
        if (!revealNodeLabel) continue;
        let priority = 8 + node.importance * 55 + Math.min(24, node.confidence * 20) - zoomMix * 45;
        if (node.status === "active") priority += 7;
        if (props.selectedId === node.id) priority += 1200;
        if (hoveredId === node.id) priority += 600;
        if (props.focusedCluster === node.cluster_id) priority += 35;
        const text =
            props.selectedId === node.id || hoveredId === node.id
                ? node.content.slice(0, 16)
                : node.subject?.trim() || node.content.slice(0, 12);
        candidates.push({
            kind: "node",
            id: node.id,
            text,
            title: node.content,
            color: memoryTypeColor(node.type),
            priority,
            x: position.x,
            y: position.y,
            z: position.z,
            selected: props.selectedId === node.id,
        });
    }

    const projected: Array<Candidate & { screenX: number; screenY: number }> = [];
    const vector = new Vector3();
    const leftMargin = width > 1180 ? 250 : 34;
    const rightMargin = width > 1180 ? 360 : width > 980 ? 340 : 34;
    const topMargin = 102;
    const bottomMargin = 142;
    for (const candidate of candidates) {
        vector.set(candidate.x, candidate.y, candidate.z).project(camera);
        if (vector.z < -1 || vector.z > 1) continue;
        const estimatedWidth = Math.min(
            230,
            candidate.text.length * (candidate.kind === "cluster" ? 13 : 11) +
                (candidate.kind === "cluster" ? 40 : 30),
        );
        const minX = leftMargin + estimatedWidth / 2;
        const maxX = width - rightMargin - estimatedWidth / 2;
        const minY = topMargin + 12;
        const maxY = height - bottomMargin - 12;
        if (maxX <= minX || maxY <= minY) continue;
        let screenX = (vector.x * 0.5 + 0.5) * width;
        let screenY = (-vector.y * 0.5 + 0.5) * height;
        if (
            screenX < -width * 0.5 ||
            screenX > width * 1.5 ||
            screenY < -height * 0.5 ||
            screenY > height * 1.5
        ) {
            continue;
        }
        // 把靠近边缘的标签收进可视区，别被左右玻璃面板切掉
        screenX = Math.min(maxX, Math.max(minX, screenX));
        screenY = Math.min(maxY, Math.max(minY, screenY));
        projected.push({ ...candidate, screenX, screenY });
    }
    projected.sort((left, right) => right.priority - left.priority);

    const placed: Array<{ x: number; y: number; width: number }> = [];
    const visible: Array<(typeof projected)[number]> = [];
    for (const candidate of projected) {
        const estimatedWidth = Math.min(
            230,
            candidate.text.length * (candidate.kind === "cluster" ? 13 : 11) +
                (candidate.kind === "cluster" ? 40 : 30),
        );
        const collides = placed.some(
            (item) =>
                Math.abs(item.x - candidate.screenX) < (item.width + estimatedWidth) / 2 + 8 &&
                Math.abs(item.y - candidate.screenY) < 25,
        );
        if (collides && !candidate.selected) continue;
        placed.push({ x: candidate.screenX, y: candidate.screenY, width: estimatedWidth });
        visible.push(candidate);
        if (visible.length >= 9) break;
    }

    for (let index = 0; index < labelEls.length; index += 1) {
        const label = labelEls[index]!;
        const candidate = visible[index];
        if (!candidate) {
            label.style.display = "none";
            label.dataset.id = "";
            continue;
        }
        const className = `sea-label kind-${candidate.kind}${
            candidate.selected ? " is-selected" : ""
        }${props.focusedCluster === candidate.id ? " is-focused" : ""}`;
        if (label.className !== className) label.className = className;
        if (label.textContent !== candidate.text) label.textContent = candidate.text;
        label.title = candidate.title;
        label.style.setProperty("--label-color", candidate.color);
        label.style.transform = `translate3d(${Math.round(candidate.screenX)}px, ${Math.round(
            candidate.screenY,
        )}px, 0) translate(-50%, -50%)`;
        label.style.zIndex = String(30 - index);
        label.style.display = "block";
        label.dataset.id = candidate.id;
        label.dataset.kind = candidate.kind;
    }
}

function resetLabels(): void {
    for (const label of labelEls) {
        label.style.display = "none";
        label.dataset.id = "";
    }
}

function animate(timestamp = performance.now()): void {
    if (disposed) return;
    animationFrame = requestAnimationFrame(animate);

    const now = timestamp;
    const delta = Math.min(0.05, (now - lastFrameTime) / 1000);
    lastFrameTime = now;
    if (!renderer || !scene || !camera || !controls) return;
    if (document.hidden || !isVisible || contextLost.value) return;
    if (reducedMotion && now - lastRenderTime < 1000 / 30) return;
    lastRenderTime = now;

    updateCameraTween(now);
    if (controls.enabled) controls.update();
    if (dust && !reducedMotion) dust.rotation.z += delta * 0.008;
    if (stars && !reducedMotion) stars.rotation.y += delta * 0.0018;

    const time = now * 0.001;
    if (pointMaterial) pointMaterial.uniforms.uTime.value = time;
    if (clusterMaterial) clusterMaterial.uniforms.uTime.value = time;
    if (portraitMaterial) portraitMaterial.uniforms.uTime.value = time;

    const distance = camera.position.distanceTo(controls.target);
    const zoomMix = smoothstep(88, 122, distance);
    if (clusterMaterial) clusterMaterial.uniforms.uLevel.value = zoomMix * 0.9;
    if (pointMaterial) pointMaterial.uniforms.uLevel.value = 1 - zoomMix * 0.45;
    if (portraitMaterial) {
        portraitMaterial.uniforms.uOpacity.value = 0.8 * smoothstep(22, 42, distance);
    }
    if (selectionRing && selectionRing.visible) {
        const pulse = 1 + Math.sin(time * 2.2) * 0.06;
        selectionRing.scale.set(6 * pulse, 6 * pulse, 1);
    }

    if (composer) composer.render();
    else renderer.render(scene, camera);
    frameCount += 1;
    const elapsed = performance.now() - fpsStartedAt;
    if (elapsed >= 500) {
        fps.value = Math.round((frameCount * 1000) / elapsed);
        frameCount = 0;
        fpsStartedAt = performance.now();
        if (!degraded && fps.value > 0 && fps.value < 32 && now - startedAt > 8000) {
            degraded = true;
            renderer.setPixelRatio(1);
            if (composer) composer.setPixelRatio(1);
            if (bloomPass) bloomPass.strength = 0.36;
            resize();
        }
    }

    labelAccumulator = (labelAccumulator + 1) % 4;
    if (labelDirty && labelAccumulator % 2 === 0) {
        labelDirty = false;
        updateLabels();
    }
}

function updateCameraTween(now: number): void {
    if (!cameraTween || !camera || !controls) return;
    const progress = Math.min(1, (now - cameraTween.started) / cameraTween.duration);
    const eased = progress < 0.5 ? 4 * progress ** 3 : 1 - Math.pow(-2 * progress + 2, 3) / 2;
    camera.position.lerpVectors(cameraTween.fromPos, cameraTween.toPos, eased);
    controls.target.lerpVectors(cameraTween.fromTarget, cameraTween.toTarget, eased);
    camera.lookAt(controls.target);
    markLabelsDirty();
    if (progress >= 1) {
        controls.enabled = true;
        controls.target.copy(cameraTween.toTarget);
        controls.update();
        cameraTween = null;
    }
}

function tweenCamera(
    target: Vector3,
    distance: number,
    yOffset: number,
    duration = 720,
    direction?: Vector3,
): void {
    if (!camera || !controls) return;
    const dir = direction
        ? direction.clone().normalize()
        : camera.position.clone().sub(controls.target);
    if (dir.lengthSq() < 0.0001) dir.set(0, 0.16, 1);
    const toPos = target.clone().add(dir.normalize().multiplyScalar(distance));
    toPos.y += yOffset;
    cameraTween = {
        fromPos: camera.position.clone(),
        toPos,
        fromTarget: controls.target.clone(),
        toTarget: target.clone(),
        started: performance.now(),
        duration,
    };
    controls.enabled = false;
}

function onPointerDown(event: PointerEvent): void {
    pointerStart = { x: event.clientX, y: event.clientY };
    if (renderer) renderer.domElement.style.cursor = "grabbing";
}

function onPointerMove(event: PointerEvent): void {
    lastPointerX = event.clientX;
    lastPointerY = event.clientY;
    if (pointerStart || pointerMoveQueued) return;
    pointerMoveQueued = true;
    requestAnimationFrame(() => {
        pointerMoveQueued = false;
        updateHover();
    });
}

function updateHover(): void {
    if (!renderer || !camera) return;
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((lastPointerX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((lastPointerY - rect.top) / rect.height) * 2 + 1;
    raycaster.params.Points = { threshold: 1.1 };
    raycaster.setFromCamera(pointer, camera);

    let nextHovered: string | null = null;
    if (points) {
        const hit = raycaster.intersectObject(points, false)[0];
        if (hit?.index !== undefined) nextHovered = renderOrder[hit.index] ?? null;
    }
    if (nextHovered !== hoveredId) {
        hoveredId = nextHovered;
        updateSelection();
        refreshLabels();
        if (renderer) renderer.domElement.style.cursor = hoveredId ? "pointer" : "grab";
    }
}

function onPointerLeave(): void {
    hoveredId = null;
    pointerStart = null;
    updateSelection();
    refreshLabels();
    if (renderer) renderer.domElement.style.cursor = "grab";
}

function onPointerUp(event: PointerEvent): void {
    if (renderer) renderer.domElement.style.cursor = hoveredId ? "pointer" : "grab";
    if (
        !pointerStart ||
        Math.abs(event.clientX - pointerStart.x) + Math.abs(event.clientY - pointerStart.y) > 5 ||
        !renderer ||
        !camera
    ) {
        pointerStart = null;
        return;
    }
    pointerStart = null;
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.params.Points = { threshold: 1.2 };
    raycaster.setFromCamera(pointer, camera);

    if (clusterPoints && (clusterMaterial?.uniforms.uLevel?.value ?? 0) > 0.08) {
        const clusterHit = raycaster.intersectObject(clusterPoints, false)[0];
        if (clusterHit?.index !== undefined) {
            const id = clusterOrder[clusterHit.index];
            if (id) emit("select-cluster", id);
            return;
        }
    }
    if (points) {
        const hit = raycaster.intersectObject(points, false)[0];
        if (hit?.index !== undefined) {
            const id = renderOrder[hit.index];
            if (id) emit("select", id);
        }
    }
}

function onContextLost(event: Event): void {
    event.preventDefault();
    contextLost.value = true;
}

function onContextRestored(): void {
    contextLost.value = false;
    rebuild();
}

function resetView(): void {
    tweenCamera(new Vector3(0, 0, 0), 82, 0, 820, new Vector3(0, 0.146, 1));
}

function focusNode(id: string): void {
    const position = layoutPositions.get(id);
    if (!position) return;
    tweenCamera(new Vector3(position.x, position.y, position.z), 34, 6);
}

function focusCluster(id: string): void {
    const center = clusterCenters.get(id);
    if (!center) return;
    tweenCamera(new Vector3(center.x, center.y, 0), 48, 10);
}

function clearDynamic(): void {
    if (dynamicGroup) {
        for (const child of [...dynamicGroup.children]) {
            dynamicGroup.remove(child);
            disposeObject(child);
        }
    }
    points = null;
    clusterPoints = null;
    edgeLines = null;
    pointGeometry = null;
    clusterGeometry = null;
    pointMaterial = null;
    clusterMaterial = null;
    renderOrder = [];
    clusterOrder = [];
    clusterCreatedAt = new Float64Array();
    nodeIndexById.clear();
    clusterIndexById.clear();
    nodeTimes = new Float64Array();
    nodeSuccessorTimes = new Float64Array();
    pointSizeAttribute = null;
    pointColorAttribute = null;
    pointAlphaAttribute = null;
    clusterAlphaAttribute = null;
    baseSizes = new Float32Array();
    baseColors = new Float32Array();
    layoutPositions.clear();
    clusterCenters.clear();
    markLabelsDirty();
    resetLabels();
}

function disposeObject(object: Object3D): void {
    object.traverse((child) => {
        const renderable = child as unknown as {
            geometry?: BufferGeometry;
            material?: Material | Material[];
        };
        renderable.geometry?.dispose();
        const materials = Array.isArray(renderable.material)
            ? renderable.material
            : renderable.material
              ? [renderable.material]
              : [];
        for (const material of materials) {
            const map = (material as { map?: Texture }).map;
            map?.dispose();
            material.dispose();
        }
    });
}

function smoothstep(edge0: number, edge1: number, value: number): number {
    const x = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
    return x * x * (3 - 2 * x);
}

function stablePhase(value: string): number {
    let hash = 2166136261;
    for (let index = 0; index < value.length; index += 1) {
        hash ^= value.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return ((hash >>> 0) / 4294967295) * Math.PI * 2;
}

function markLabelsDirty(): void {
    labelDirty = true;
}

function refreshLabels(): void {
    labelDirty = false;
    updateLabels(true);
}

watch(
    () => [props.nodes, props.edges, props.clusters],
    () => {
        void nextTick(rebuild);
    },
    { deep: false },
);

watch(
    () => props.selectedId,
    () => {
        updateSelection();
        refreshLabels();
    },
);

watch(() => props.focusedCluster, refreshLabels);

watch(
    () => props.timelineValue,
    () => {
        updateTimeline();
        refreshLabels();
    },
);

defineExpose({ resetView, focusNode, focusCluster });

onMounted(setup);

onBeforeUnmount(() => {
    disposed = true;
    cancelAnimationFrame(animationFrame);
    resizeObserver?.disconnect();
    resizeObserver = null;
    intersectionObserver?.disconnect();
    intersectionObserver = null;
    if (renderer) {
        renderer.domElement.removeEventListener("webglcontextlost", onContextLost);
        renderer.domElement.removeEventListener("webglcontextrestored", onContextRestored);
        renderer.domElement.removeEventListener("pointerdown", onPointerDown);
        renderer.domElement.removeEventListener("pointerup", onPointerUp);
        renderer.domElement.removeEventListener("pointermove", onPointerMove);
        renderer.domElement.removeEventListener("pointerleave", onPointerLeave);
    }
    controls?.removeEventListener("change", markLabelsDirty);
    controls?.dispose();
    controls = null;
    clearDynamic();
    if (staticGroup) {
        for (const child of [...staticGroup.children]) {
            staticGroup.remove(child);
            disposeObject(child);
        }
    }
    if (camera) {
        if (portraitMesh) {
            camera.remove(portraitMesh);
            disposeObject(portraitMesh);
            portraitMesh = null;
        }
        if (glowSprite) {
            camera.remove(glowSprite);
            const glowMaterial = glowSprite.material;
            if (glowMaterial instanceof SpriteMaterial) glowMaterial.map?.dispose();
            glowMaterial.dispose();
            glowSprite = null;
        }
    }
    portraitTexture?.dispose();
    portraitTexture = null;
    composer?.dispose();
    composer = null;
    bloomPass?.dispose();
    bloomPass = null;
    renderer?.dispose();
    renderer?.domElement.remove();
    renderer = null;
    scene = null;
    camera = null;
    staticGroup = null;
    dynamicGroup = null;
    labelEls = [];
    labelLayer.value?.replaceChildren();
});
</script>

<style scoped>
.sea3d-root {
    position: absolute;
    inset: 0;
    overflow: hidden;
    background: #08040f;
}

.sea3d-root :deep(canvas) {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    touch-action: none;
}

.sea3d-labels {
    position: absolute;
    inset: 0;
    z-index: 5;
    overflow: hidden;
    pointer-events: none;
}

.sea3d-labels :deep(.sea-label) {
    position: absolute;
    left: 0;
    top: 0;
    display: none;
    max-width: 230px;
    overflow: hidden;
    padding: 4px 9px;
    border: 1px solid rgba(195, 165, 255, 0.15);
    border-radius: 999px;
    background: rgba(14, 8, 26, 0.52);
    box-shadow: 0 4px 18px rgba(0, 0, 0, 0.24);
    color: #ddcdf0;
    font:
        500 10.5px/1.4 system-ui,
        -apple-system,
        "Segoe UI",
        sans-serif;
    letter-spacing: 0.02em;
    text-overflow: ellipsis;
    white-space: nowrap;
    cursor: pointer;
    pointer-events: auto;
    backdrop-filter: blur(10px) saturate(135%);
    -webkit-backdrop-filter: blur(10px) saturate(135%);
    transition:
        background 0.18s ease,
        border-color 0.18s ease,
        color 0.18s ease;
    will-change: transform;
}

.sea3d-labels :deep(.sea-label)::before {
    content: "";
    display: inline-block;
    width: 5px;
    height: 5px;
    margin-right: 6px;
    border-radius: 50%;
    background: var(--label-color, #c4a7ff);
    box-shadow: 0 0 8px var(--label-color, #c4a7ff);
    vertical-align: 1px;
}

.sea3d-labels :deep(.sea-label.kind-cluster) {
    padding: 5px 11px;
    border-color: rgba(205, 175, 255, 0.22);
    background: rgba(16, 9, 28, 0.6);
    color: #f1e7ff;
    font-size: 11.5px;
    font-weight: 500;
    letter-spacing: 0.08em;
}

.sea3d-labels :deep(.sea-label.kind-node) {
    color: #c6b4dd;
    background: rgba(12, 7, 22, 0.48);
}

.sea3d-labels :deep(.sea-label:hover),
.sea3d-labels :deep(.sea-label.is-focused) {
    border-color: rgba(220, 195, 255, 0.5);
    background: rgba(30, 16, 48, 0.78);
    color: #faf4ff;
}

.sea3d-labels :deep(.sea-label.is-selected) {
    border-color: rgba(230, 205, 255, 0.7);
    background: rgba(36, 20, 58, 0.86);
    color: #ffffff;
    box-shadow:
        0 0 0 1px rgba(180, 140, 255, 0.12),
        0 0 22px rgba(150, 100, 255, 0.28);
}

.sea3d-badge {
    position: absolute;
    left: 24px;
    bottom: 128px;
    z-index: 6;
    padding: 5px 9px;
    border: 1px solid rgba(195, 165, 255, 0.12);
    border-radius: 999px;
    background: rgba(14, 8, 26, 0.55);
    color: rgba(200, 180, 230, 0.7);
    font-size: 9.5px;
    letter-spacing: 0.04em;
    pointer-events: none;
}

.sea3d-lost {
    position: absolute;
    inset: 0;
    z-index: 8;
    display: grid;
    place-content: center;
    gap: 8px;
    padding: 24px;
    background: rgba(7, 4, 14, 0.5);
    color: #c3b2dd;
    text-align: center;
    pointer-events: none;
}

.sea3d-lost strong {
    color: #eadcff;
    font-size: 15px;
    font-weight: 500;
    letter-spacing: 0.08em;
}

.sea3d-lost span {
    font-size: 11px;
}

@media (max-width: 980px) {
    .sea3d-badge {
        display: none;
    }
}
</style>
