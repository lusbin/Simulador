const form = document.querySelector("#simulationForm");
const pauseBtn = document.querySelector("#pauseBtn");
const resetBtn = document.querySelector("#resetBtn");
const downloadReportBtn = document.querySelector("#downloadReportBtn");
const manualTotal = document.querySelector("#manualTotal");

const ui = {
    clock: document.querySelector("#clock"),
    queueCount: document.querySelector("#queueCount"),
    servedCount: document.querySelector("#servedCount"),
    avgWait: document.querySelector("#avgWait"),
    avgSystem: document.querySelector("#avgSystem"),
    utilization: document.querySelector("#utilization"),
    incoming: document.querySelector("#incoming"),
    queue: document.querySelector("#queue"),
    completed: document.querySelector("#completed"),
    serversGrid: document.querySelector("#serversGrid"),
    eventLog: document.querySelector("#eventLog"),
    prioritySummary: document.querySelector("#prioritySummary"),
    reportSummary: document.querySelector("#reportSummary"),
    reportDiagnosis: document.querySelector("#reportDiagnosis"),
    reportBody: document.querySelector("#reportBody"),
    queue3dCanvas: document.querySelector("#queue3dCanvas"),
    threeStage: document.querySelector(".three-stage")
};

let simulation = null;
let timer = null;
let paused = false;
let threeView = null;

const priorityColors = {
    1: 0xb64242,
    2: 0xb7791f,
    3: 0x3767b1,
    4: 0x0f8f6b,
    5: 0x2b8ba0
};

function seededRandom(seed) {
    let value = seed % 2147483647;
    if (value <= 0) value += 2147483646;
    return () => {
        value = value * 16807 % 2147483647;
        return (value - 1) / 2147483646;
    };
}

function exponential(mean, random) {
    return -Math.log(1 - random()) * mean;
}

function readConfig() {
    const priorityCounts = [1, 2, 3, 4, 5].map((n) => Number(document.querySelector(`#p${n}`).value));
    const distributionMode = document.querySelector("input[name='distributionMode']:checked").value;
    return {
        totalClients: Number(document.querySelector("#totalClients").value),
        duration: Number(document.querySelector("#duration").value),
        servers: Number(document.querySelector("#servers").value),
        serviceMean: Number(document.querySelector("#serviceMean").value),
        speed: Number(document.querySelector("#speed").value),
        seed: Number(document.querySelector("#seed").value),
        distributionMode,
        priorityCounts
    };
}

function priorityName(priority) {
    return {
        1: "Preferencial",
        2: "Prioritaria",
        3: "Menor con acudiente",
        4: "Trámite simple",
        5: "Caso complejo"
    }[priority];
}

function pickPriority(random) {
    const draw = random();
    if (draw < 0.12) return 1;
    if (draw < 0.27) return 2;
    if (draw < 0.40) return 3;
    if (draw < 0.78) return 4;
    return 5;
}

function prioritiesFromManualCounts(counts, random) {
    const priorities = counts.flatMap((count, index) => Array.from({ length: count }, () => index + 1));
    for (let i = priorities.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [priorities[i], priorities[j]] = [priorities[j], priorities[i]];
    }
    return priorities;
}

function createSimulation(config) {
    const random = seededRandom(config.seed);
    const arrivalMean = config.duration / config.totalClients;
    const arrivals = [];
    const manualPriorities = config.distributionMode === "manual"
        ? prioritiesFromManualCounts(config.priorityCounts, random)
        : [];
    let time = 0;

    for (let i = 1; i <= config.totalClients; i++) {
        time += exponential(arrivalMean, random);
        const priority = config.distributionMode === "manual" ? manualPriorities[i - 1] : pickPriority(random);
        const complexityFactor = [0, 1.25, 1.15, 1.05, 0.86, 1.45][priority];
        arrivals.push({
            id: i,
            label: `U${i}`,
            priority,
            type: priorityName(priority),
            arrivalTime: Math.min(time, config.duration + 10),
            serviceTime: Math.max(0.4, exponential(config.serviceMean * complexityFactor, random)),
            startTime: null,
            endTime: null,
            server: null
        });
    }

    arrivals.sort((a, b) => a.arrivalTime - b.arrivalTime);

    return {
        config,
        time: 0,
        nextArrivalIndex: 0,
        pendingArrivals: arrivals,
        queue: [],
        servers: Array.from({ length: config.servers }, (_, index) => ({ id: index + 1, customer: null, busyUntil: 0, busyTime: 0 })),
        completed: [],
        eventLog: [],
        priorityTotals: new Map([1, 2, 3, 4, 5].map((priority) => [priority, { arrived: 0, completed: 0 }])),
        finished: false
    };
}

function validateConfig(config) {
    if (config.totalClients <= 0 || config.duration <= 0 || config.servers <= 0 || config.serviceMean <= 0) {
        alert("Revisa los parámetros: clientes, duración, servidores y tiempo medio de atención deben ser mayores que cero.");
        return false;
    }
    if (config.distributionMode === "manual") {
        const manualSum = config.priorityCounts.reduce((sum, value) => sum + value, 0);
        if (manualSum !== config.totalClients) {
            alert(`La distribución manual suma ${manualSum}, pero el total de clientes es ${config.totalClients}. Ajusta las cantidades C1-C5.`);
            return false;
        }
    }
    validateQueueModelBeforeRun(config);
    return true;
}

function estimateQueueModelFromConfig(config) {
    const lambda = config.totalClients / config.duration;
    const mu = 1 / config.serviceMean;
    const capacity = config.servers * mu;
    const rho = lambda / capacity;
    const offeredLoad = lambda / mu;

    return {
        lambda,
        mu,
        capacity,
        rho,
        offeredLoad
    };
}

function validateQueueModelBeforeRun(config) {
    const model = estimateQueueModelFromConfig(config);
    const messages = [];

    if (model.rho > 1) {
        messages.push(`El sistema no es estable: P o rho = ${model.rho.toFixed(2)} es mayor que 1.`);
        messages.push("La tasa de llegada supera la capacidad de atención; la fila tenderá a crecer sin control.");
    } else if (model.rho >= 0.85) {
        messages.push(`Advertencia: P o rho = ${model.rho.toFixed(2)}. El sistema es matemáticamente estable, pero opera en zona crítica.`);
        messages.push("Con variaciones normales en llegadas o servicios pueden aparecer esperas altas.");
    }

    if (model.offeredLoad >= config.servers) {
        messages.push(`La carga ofrecida A = ${model.offeredLoad.toFixed(2)} es igual o mayor que los ${config.servers} servidores disponibles.`);
    }

    if (config.serviceMean > config.duration / Math.max(1, config.totalClients)) {
        messages.push("El tiempo medio de atención es mayor que el tiempo promedio entre llegadas; esto puede producir congestión.");
    }

    if (messages.length) {
        alert([
            "Validación del modelo de colas",
            "",
            ...messages,
            "",
            `λ = ${model.lambda.toFixed(3)} clientes/min`,
            `μ = ${model.mu.toFixed(3)} clientes/min por servidor`,
            `Capacidad total = ${model.capacity.toFixed(3)} clientes/min`
        ].join("\n"));
    }
}

function initThreeView() {
    if (!ui.queue3dCanvas || !window.THREE) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xe9f0ed);

    const camera = new THREE.PerspectiveCamera(48, 1, 0.1, 100);
    camera.position.set(0, 8.5, 11);
    camera.lookAt(0, 0, 0);

    const renderer = new THREE.WebGLRenderer({
        canvas: ui.queue3dCanvas,
        antialias: true
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

    const ambient = new THREE.HemisphereLight(0xffffff, 0x6b7b73, 2.2);
    scene.add(ambient);

    const mainLight = new THREE.DirectionalLight(0xffffff, 2.8);
    mainLight.position.set(5, 9, 6);
    scene.add(mainLight);

    const floor = new THREE.Mesh(
        new THREE.BoxGeometry(14, 0.08, 8),
        new THREE.MeshStandardMaterial({ color: 0xf8fbfa, roughness: 0.85 })
    );
    floor.position.y = -0.08;
    scene.add(floor);

    const path = new THREE.Mesh(
        new THREE.BoxGeometry(12.6, 0.04, 1.15),
        new THREE.MeshStandardMaterial({ color: 0xdce9e4, roughness: 0.95 })
    );
    path.position.set(-0.2, 0, 1.85);
    scene.add(path);

    const queueLine = new THREE.Mesh(
        new THREE.BoxGeometry(5.3, 0.05, 0.14),
        new THREE.MeshStandardMaterial({ color: 0x88a99b, roughness: 0.6 })
    );
    queueLine.position.set(-2.2, 0.03, 1.15);
    scene.add(queueLine);

    threeView = {
        scene,
        camera,
        renderer,
        customerMeshes: new Map(),
        serverMeshes: [],
        lastServerCount: 0,
        clock: new THREE.Clock()
    };

    ui.threeStage?.classList.add("ready");
    rebuildThreeServers(7);
    resizeThreeView();
    window.addEventListener("resize", resizeThreeView);
    requestAnimationFrame(animateThreeView);
}

function resizeThreeView() {
    if (!threeView || !ui.queue3dCanvas) return;
    const rect = ui.queue3dCanvas.getBoundingClientRect();
    threeView.renderer.setSize(rect.width, rect.height, false);
    threeView.camera.aspect = rect.width / Math.max(1, rect.height);
    threeView.camera.updateProjectionMatrix();
}

function rebuildThreeServers(count) {
    if (!threeView || threeView.lastServerCount === count) return;
    threeView.serverMeshes.forEach((mesh) => threeView.scene.remove(mesh));
    threeView.serverMeshes = [];
    threeView.lastServerCount = count;

    for (let i = 0; i < count; i++) {
        const pos = serverPosition(i + 1, count);
        const group = new THREE.Group();
        group.position.set(pos.x, 0, pos.z);

        const counter = new THREE.Mesh(
            new THREE.BoxGeometry(1.35, 0.35, 0.72),
            new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, metalness: 0.03 })
        );
        counter.position.y = 0.2;
        group.add(counter);

        const screen = new THREE.Mesh(
            new THREE.BoxGeometry(0.6, 0.42, 0.05),
            new THREE.MeshStandardMaterial({ color: 0x263431, roughness: 0.45 })
        );
        screen.position.set(0, 0.72, -0.18);
        group.add(screen);

        const chair = new THREE.Mesh(
            new THREE.CylinderGeometry(0.22, 0.25, 0.25, 18),
            new THREE.MeshStandardMaterial({ color: 0x90a49c, roughness: 0.75 })
        );
        chair.position.set(0, 0.12, 0.78);
        group.add(chair);

        threeView.scene.add(group);
        threeView.serverMeshes.push(group);
    }
}

function serverPosition(serverId, totalServers) {
    const index = serverId - 1;
    const columns = Math.min(4, Math.max(1, totalServers));
    const rows = Math.ceil(totalServers / columns);
    const col = index % columns;
    const row = Math.floor(index / columns);
    const startX = -((columns - 1) * 1.85) / 2;
    const startZ = -2.05 - ((rows - 1) * 1.15) / 2;
    return {
        x: startX + col * 1.85,
        z: startZ + row * 1.15
    };
}

function makeCustomerMesh(customer) {
    const group = new THREE.Group();
    const color = priorityColors[customer.priority] || priorityColors[5];
    const body = new THREE.Mesh(
        new THREE.SphereGeometry(0.24, 24, 18),
        new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.05 })
    );
    body.position.y = 0.42;
    group.add(body);

    const base = new THREE.Mesh(
        new THREE.CylinderGeometry(0.12, 0.16, 0.34, 18),
        new THREE.MeshStandardMaterial({ color: 0x263431, roughness: 0.7 })
    );
    base.position.y = 0.16;
    group.add(base);

    group.userData.target = new THREE.Vector3(-6, 0, 2.8);
    group.position.copy(group.userData.target);
    return group;
}

function collectThreeTargets() {
    if (!simulation) return new Map();
    const targets = new Map();

    simulation.pendingArrivals
        .slice(simulation.nextArrivalIndex, simulation.nextArrivalIndex + 12)
        .forEach((customer, index) => {
            targets.set(customer.id, {
                customer,
                x: -5.9 + (index % 4) * 0.58,
                z: 3.0 - Math.floor(index / 4) * 0.48
            });
        });

    [...simulation.queue]
        .sort((a, b) => a.priority - b.priority || a.arrivalTime - b.arrivalTime)
        .slice(0, 34)
        .forEach((customer, index) => {
            targets.set(customer.id, {
                customer,
                x: -4.85 + (index % 12) * 0.55,
                z: 1.55 + Math.floor(index / 12) * 0.48
            });
        });

    simulation.servers.forEach((server) => {
        if (!server.customer) return;
        const pos = serverPosition(server.id, simulation.config.servers);
        targets.set(server.customer.id, {
            customer: server.customer,
            x: pos.x,
            z: pos.z + 0.78
        });
    });

    simulation.completed.slice(-20).forEach((customer, index) => {
        targets.set(customer.id, {
            customer,
            x: 5.4 - (index % 5) * 0.52,
            z: 2.45 - Math.floor(index / 5) * 0.48
        });
    });

    return targets;
}

function syncThreeView() {
    if (!threeView || !simulation) return;
    rebuildThreeServers(simulation.config.servers);
    const targets = collectThreeTargets();

    for (const [id, item] of targets.entries()) {
        if (!threeView.customerMeshes.has(id)) {
            const mesh = makeCustomerMesh(item.customer);
            threeView.scene.add(mesh);
            threeView.customerMeshes.set(id, mesh);
        }
        const mesh = threeView.customerMeshes.get(id);
        mesh.userData.target.set(item.x, 0, item.z);
        mesh.userData.priority = item.customer.priority;
    }

    for (const [id, mesh] of threeView.customerMeshes.entries()) {
        if (!targets.has(id)) {
            threeView.scene.remove(mesh);
            threeView.customerMeshes.delete(id);
        }
    }
}

function animateThreeView() {
    if (!threeView) return;
    const elapsed = threeView.clock.getElapsedTime();
    threeView.customerMeshes.forEach((mesh) => {
        if (mesh.userData.target) {
            mesh.position.lerp(mesh.userData.target, 0.12);
            mesh.position.y = Math.sin(elapsed * 3 + mesh.position.x) * 0.035;
            mesh.rotation.y += 0.012;
        }
    });
    threeView.renderer.render(threeView.scene, threeView.camera);
    requestAnimationFrame(animateThreeView);
}

function nextCustomer(queue) {
    if (!queue.length) return null;
    let bestIndex = 0;
    for (let i = 1; i < queue.length; i++) {
        const challenger = queue[i];
        const best = queue[bestIndex];
        if (challenger.priority < best.priority || (challenger.priority === best.priority && challenger.arrivalTime < best.arrivalTime)) {
            bestIndex = i;
        }
    }
    return queue.splice(bestIndex, 1)[0];
}

function addLog(message) {
    simulation.eventLog.unshift(`${simulation.time.toFixed(1)} min - ${message}`);
    simulation.eventLog = simulation.eventLog.slice(0, 50);
}

function assignServers() {
    for (const server of simulation.servers) {
        if (server.customer || !simulation.queue.length) continue;
        const customer = nextCustomer(simulation.queue);
        customer.startTime = simulation.time;
        customer.endTime = simulation.time + customer.serviceTime;
        customer.server = server.id;
        server.customer = customer;
        server.busyUntil = customer.endTime;
        server.busyTime += customer.serviceTime;
        addLog(`${customer.label} pasa a ventanilla ${server.id} (C${customer.priority})`);
    }
}

function stepSimulation() {
    if (!simulation || simulation.finished || paused) return;

    const activeEnds = simulation.servers
        .filter((server) => server.customer)
        .map((server) => server.busyUntil);
    const nextArrival = simulation.pendingArrivals[simulation.nextArrivalIndex]?.arrivalTime ?? Infinity;
    const nextEnd = activeEnds.length ? Math.min(...activeEnds) : Infinity;
    const nextTime = Math.min(nextArrival, nextEnd);

    if (nextTime === Infinity) {
        finishSimulation();
        return;
    }

    simulation.time = nextTime;

    for (const server of simulation.servers) {
        if (server.customer && server.busyUntil <= simulation.time + 0.0001) {
            const customer = server.customer;
            simulation.completed.push(customer);
            simulation.priorityTotals.get(customer.priority).completed += 1;
            addLog(`${customer.label} termina atención en ventanilla ${server.id}`);
            server.customer = null;
        }
    }

    while (simulation.pendingArrivals[simulation.nextArrivalIndex]?.arrivalTime <= simulation.time + 0.0001) {
        const customer = simulation.pendingArrivals[simulation.nextArrivalIndex];
        simulation.nextArrivalIndex += 1;
        simulation.queue.push(customer);
        simulation.priorityTotals.get(customer.priority).arrived += 1;
        addLog(`${customer.label} llega y entra al sistema (C${customer.priority})`);
    }

    assignServers();
    render();

    if (simulation.completed.length >= simulation.config.totalClients) {
        finishSimulation();
    }
}

function finishSimulation() {
    if (!simulation) return;
    simulation.finished = true;
    clearInterval(timer);
    timer = null;
    pauseBtn.disabled = true;
    pauseBtn.textContent = "Pausar";
    addLog("Simulación finalizada");
    render();
    renderFinalReport();
}

function customerNode(customer, small = false) {
    const div = document.createElement("div");
    div.className = `customer c${customer.priority}${small ? " small" : ""}`;
    div.title = `${customer.label} - Prioridad C${customer.priority}`;
    div.textContent = customer.label.replace("U", "");
    return div;
}

function renderServers() {
    ui.serversGrid.innerHTML = "";
    for (const server of simulation.servers) {
        const div = document.createElement("div");
        div.className = `server${server.customer ? " busy" : ""}`;
        const remaining = server.customer ? Math.max(0, server.busyUntil - simulation.time).toFixed(1) : "0.0";
        div.innerHTML = `
            <div class="server-icon">${server.id}</div>
            <div>
                <strong>${server.customer ? server.customer.label + " - C" + server.customer.priority : "Libre"}</strong>
                <span>${server.customer ? "Termina en " + remaining + " min" : "Disponible para llamar"}</span>
            </div>
        `;
        ui.serversGrid.appendChild(div);
    }
}

function render() {
    if (!simulation) return;
    const completed = simulation.completed;
    const totalWait = completed.reduce((sum, customer) => sum + (customer.startTime - customer.arrivalTime), 0);
    const totalSystem = completed.reduce((sum, customer) => sum + (customer.endTime - customer.arrivalTime), 0);
    const completedBusy = completed.reduce((sum, customer) => sum + customer.serviceTime, 0);
    const activeBusy = simulation.servers.reduce((sum, server) => {
        if (!server.customer) return sum;
        return sum + Math.max(0, simulation.time - server.customer.startTime);
    }, 0);
    const totalBusy = completedBusy + activeBusy;
    const possibleBusy = Math.max(1, simulation.time * simulation.config.servers);

    ui.clock.textContent = `${simulation.time.toFixed(1)} min`;
    ui.queueCount.textContent = simulation.queue.length;
    ui.servedCount.textContent = completed.length;
    ui.avgWait.textContent = `${(completed.length ? totalWait / completed.length : 0).toFixed(1)} min`;
    ui.avgSystem.textContent = `${(completed.length ? totalSystem / completed.length : 0).toFixed(1)} min`;
    ui.utilization.textContent = `${Math.min(100, (totalBusy / possibleBusy) * 100).toFixed(0)}%`;

    ui.incoming.innerHTML = "";
    simulation.pendingArrivals
        .slice(simulation.nextArrivalIndex, simulation.nextArrivalIndex + 10)
        .forEach((customer) => ui.incoming.appendChild(customerNode(customer, true)));

    ui.queue.innerHTML = "";
    [...simulation.queue]
        .sort((a, b) => a.priority - b.priority || a.arrivalTime - b.arrivalTime)
        .forEach((customer) => ui.queue.appendChild(customerNode(customer)));

    ui.completed.innerHTML = "";
    completed.slice(-18).reverse().forEach((customer) => ui.completed.appendChild(customerNode(customer, true)));

    renderServers();

    ui.eventLog.innerHTML = "";
    simulation.eventLog.forEach((entry) => {
        const li = document.createElement("li");
        li.textContent = entry;
        ui.eventLog.appendChild(li);
    });

    ui.prioritySummary.innerHTML = "";
    for (const [priority, totals] of simulation.priorityTotals.entries()) {
        const div = document.createElement("div");
        div.className = "summary-item";
        div.innerHTML = `<strong>C${priority}</strong><span>${totals.completed}/${totals.arrived} atendidos</span>`;
        ui.prioritySummary.appendChild(div);
    }

    syncThreeView();
}

function formatMinutes(value) {
    return `${value.toFixed(2)} min`;
}

function factorial(value) {
    let result = 1;
    for (let i = 2; i <= value; i++) result *= i;
    return result;
}

function calculateMathematicalMetrics() {
    const completed = simulation.completed;
    const config = simulation.config;
    const lambda = config.totalClients / config.duration;
    const meanService = completed.length
        ? completed.reduce((sum, customer) => sum + customer.serviceTime, 0) / completed.length
        : config.serviceMean;
    const mu = 1 / meanService;
    const servers = config.servers;
    const capacity = servers * mu;
    const rho = lambda / capacity;
    const traffic = lambda / mu;
    const simulatedWait = completed.length
        ? completed.reduce((sum, customer) => sum + (customer.startTime - customer.arrivalTime), 0) / completed.length
        : 0;
    const simulatedSystem = completed.length
        ? completed.reduce((sum, customer) => sum + (customer.endTime - customer.arrivalTime), 0) / completed.length
        : 0;
    const simulatedLq = lambda * simulatedWait;
    const simulatedL = lambda * simulatedSystem;
    const stable = rho < 1;

    let p0 = 0;
    let pw = 1;
    let theoreticalLq = Infinity;
    let theoreticalWq = Infinity;
    let theoreticalW = Infinity;
    let theoreticalL = Infinity;

    if (stable) {
        let sum = 0;
        for (let n = 0; n < servers; n++) {
            sum += Math.pow(traffic, n) / factorial(n);
        }
        const tail = Math.pow(traffic, servers) / (factorial(servers) * (1 - rho));
        p0 = 1 / (sum + tail);
        pw = tail * p0;
        theoreticalLq = (p0 * Math.pow(traffic, servers) * rho) / (factorial(servers) * Math.pow(1 - rho, 2));
        theoreticalWq = theoreticalLq / lambda;
        theoreticalW = theoreticalWq + (1 / mu);
        theoreticalL = lambda * theoreticalW;
    }

    return {
        lambda,
        mu,
        servers,
        capacity,
        rho,
        p0,
        pw,
        stable,
        meanService,
        simulatedWait,
        simulatedSystem,
        simulatedLq,
        simulatedL,
        theoreticalLq,
        theoreticalWq,
        theoreticalW,
        theoreticalL
    };
}

function buildDiagnosis(metrics) {
    const issues = [];
    const recommendations = [];
    if (!metrics.stable || metrics.rho >= 0.85) {
        issues.push("La utilización de los servidores es demasiado alta; el sistema trabaja cerca del límite y cualquier aumento de llegadas genera acumulación de fila.");
        recommendations.push("Aumentar ventanillas activas en hora pico o reasignar asesores de procesos de baja demanda.");
    }
    if (metrics.simulatedWait > 8) {
        issues.push("El tiempo promedio de espera supera un umbral operativo razonable para atención presencial.");
        recommendations.push("Implementar preclasificación en entrada para separar trámites simples, casos complejos y usuarios prioritarios.");
    }
    if (metrics.simulatedLq > metrics.servers) {
        issues.push("La longitud promedio estimada de cola es mayor que la cantidad de servidores, señal de congestión sostenida.");
        recommendations.push("Reducir tiempos de servicio con formatos previos, validación documental antes de ventanilla y turnos digitales.");
    }
    if (metrics.meanService > 6) {
        issues.push("El tiempo medio de servicio es alto para la demanda observada.");
        recommendations.push("Crear una ventanilla rápida para trámites simples y derivar casos complejos a atención especializada.");
    }
    if (!issues.length) {
        issues.push("El sistema es matemáticamente estable, pero debe monitorearse porque en salud la variabilidad de llegada puede cambiar rápido.");
        recommendations.push("Mantener medición por franjas horarias y activar personal de apoyo cuando la utilización supere 85%.");
    }
    recommendations.push("Medir diariamente llegadas por minuto, duración de atención y abandono de fila para recalibrar el modelo M/M/s.");
    return {
        conclusion: metrics.stable && metrics.rho < 0.85 && metrics.simulatedWait <= 8
            ? "El sistema es viable bajo los parámetros simulados, aunque requiere seguimiento."
            : "En la simulación el sistema no es viable operativamente porque presenta congestión, espera elevada o utilización crítica.",
        issues,
        recommendations: [...new Set(recommendations)]
    };
}

function renderFinalReport() {
    const completed = [...simulation.completed].sort((a, b) => a.id - b.id);
    const metrics = calculateMathematicalMetrics();
    const diagnosis = buildDiagnosis(metrics);
    const totalsByPriority = [1, 2, 3, 4, 5].map((priority) => ({
        priority,
        total: completed.filter((customer) => customer.priority === priority).length
    }));

    ui.reportSummary.innerHTML = totalsByPriority
        .map((item) => `<span>C${item.priority} ${priorityName(item.priority)}: <strong>${item.total}</strong></span>`)
        .join("");
    ui.reportDiagnosis.innerHTML = `
        <article class="diagnosis-card ${diagnosis.conclusion.includes("no es viable") ? "danger" : "ok"}">
            <h3>Conclusión</h3>
            <p>${diagnosis.conclusion}</p>
        </article>
        <article class="diagnosis-card">
            <h3>Parámetros M/M/${metrics.servers}</h3>
            <p>λ=${metrics.lambda.toFixed(3)} clientes/min, μ=${metrics.mu.toFixed(3)} clientes/min por servidor, capacidad=${metrics.capacity.toFixed(3)} clientes/min, ρ=${(metrics.rho * 100).toFixed(1)}%.</p>
        </article>
        <article class="diagnosis-card">
            <h3>Métricas de cola</h3>
            <p>Simulación: Wq=${formatMinutes(metrics.simulatedWait)}, W=${formatMinutes(metrics.simulatedSystem)}, Lq=${metrics.simulatedLq.toFixed(2)}, L=${metrics.simulatedL.toFixed(2)}.</p>
            <p>Modelo M/M/s: Wq=${Number.isFinite(metrics.theoreticalWq) ? formatMinutes(metrics.theoreticalWq) : "inestable"}, W=${Number.isFinite(metrics.theoreticalW) ? formatMinutes(metrics.theoreticalW) : "inestable"}, Lq=${Number.isFinite(metrics.theoreticalLq) ? metrics.theoreticalLq.toFixed(2) : "inestable"}.</p>
        </article>
        <article class="diagnosis-card">
            <h3>Fallas detectadas</h3>
            <ul>${diagnosis.issues.map((item) => `<li>${item}</li>`).join("")}</ul>
        </article>
        <article class="diagnosis-card">
            <h3>Recomendaciones</h3>
            <ul>${diagnosis.recommendations.map((item) => `<li>${item}</li>`).join("")}</ul>
        </article>
    `;

    ui.reportBody.innerHTML = "";
    completed.forEach((customer) => {
        const tr = document.createElement("tr");
        tr.innerHTML = `
            <td>${customer.label}</td>
            <td>C${customer.priority}</td>
            <td>${customer.type}</td>
            <td>${formatMinutes(customer.arrivalTime)}</td>
            <td>${formatMinutes(customer.startTime)}</td>
            <td>${formatMinutes(customer.endTime)}</td>
            <td>${formatMinutes(customer.startTime - customer.arrivalTime)}</td>
            <td>${formatMinutes(customer.serviceTime)}</td>
            <td>${formatMinutes(customer.endTime - customer.arrivalTime)}</td>
            <td>${customer.server}</td>
        `;
        ui.reportBody.appendChild(tr);
    });
    downloadReportBtn.disabled = false;
}

function resetReport() {
    downloadReportBtn.disabled = true;
    ui.reportSummary.innerHTML = "";
    ui.reportDiagnosis.innerHTML = "";
    ui.reportBody.innerHTML = `<tr><td colspan="10">El informe se completa al terminar la simulación.</td></tr>`;
}

function downloadReport() {
    if (!simulation || !simulation.completed.length) return;
    const completed = [...simulation.completed].sort((a, b) => a.id - b.id);
    const metrics = calculateMathematicalMetrics();
    const diagnosis = buildDiagnosis(metrics);
    const priorityRows = [1, 2, 3, 4, 5].map((priority) => `
        <tr>
            <td>C${priority}</td>
            <td>${priorityName(priority)}</td>
            <td>${completed.filter((customer) => customer.priority === priority).length}</td>
        </tr>
    `).join("");
    const detailRows = completed.map((customer) => `
        <tr>
            <td>${customer.label}</td>
            <td>C${customer.priority}</td>
            <td>${customer.type}</td>
            <td>${customer.arrivalTime.toFixed(2)}</td>
            <td>${customer.startTime.toFixed(2)}</td>
            <td>${customer.endTime.toFixed(2)}</td>
            <td>${(customer.startTime - customer.arrivalTime).toFixed(2)}</td>
            <td>${customer.serviceTime.toFixed(2)}</td>
            <td>${(customer.endTime - customer.arrivalTime).toFixed(2)}</td>
            <td>${customer.server}</td>
        </tr>
    `).join("");
    const html = `
        <html>
        <head><meta charset="utf-8"></head>
        <body>
        <h1>Informe de simulación EPS</h1>
        <h2>Conclusión</h2>
        <p>${diagnosis.conclusion}</p>
        <h2>Parámetros matemáticos M/M/${metrics.servers}</h2>
        <table border="1">
            <tr><th>Indicador</th><th>Valor</th></tr>
            <tr><td>Clientes simulados</td><td>${simulation.config.totalClients}</td></tr>
            <tr><td>Duración observada</td><td>${simulation.config.duration} min</td></tr>
            <tr><td>Servidores</td><td>${metrics.servers}</td></tr>
            <tr><td>Lambda - tasa de llegada</td><td>${metrics.lambda.toFixed(3)} clientes/min</td></tr>
            <tr><td>Mu - tasa de servicio por servidor</td><td>${metrics.mu.toFixed(3)} clientes/min</td></tr>
            <tr><td>Capacidad total</td><td>${metrics.capacity.toFixed(3)} clientes/min</td></tr>
            <tr><td>Utilización rho</td><td>${(metrics.rho * 100).toFixed(1)}%</td></tr>
            <tr><td>Probabilidad de esperar</td><td>${Number.isFinite(metrics.pw) ? (metrics.pw * 100).toFixed(1) + "%" : "Inestable"}</td></tr>
            <tr><td>Wq simulado</td><td>${metrics.simulatedWait.toFixed(2)} min</td></tr>
            <tr><td>W simulado</td><td>${metrics.simulatedSystem.toFixed(2)} min</td></tr>
            <tr><td>Lq simulado</td><td>${metrics.simulatedLq.toFixed(2)}</td></tr>
            <tr><td>L simulado</td><td>${metrics.simulatedL.toFixed(2)}</td></tr>
            <tr><td>Wq modelo M/M/s</td><td>${Number.isFinite(metrics.theoreticalWq) ? metrics.theoreticalWq.toFixed(2) + " min" : "Inestable"}</td></tr>
            <tr><td>Lq modelo M/M/s</td><td>${Number.isFinite(metrics.theoreticalLq) ? metrics.theoreticalLq.toFixed(2) : "Inestable"}</td></tr>
        </table>
        <h2>Distribución de usuarios atendidos</h2>
        <table border="1"><tr><th>Clase</th><th>Tipo</th><th>Total</th></tr>${priorityRows}</table>
        <h2>Fallas detectadas</h2>
        <ul>${diagnosis.issues.map((item) => `<li>${item}</li>`).join("")}</ul>
        <h2>Recomendaciones</h2>
        <ul>${diagnosis.recommendations.map((item) => `<li>${item}</li>`).join("")}</ul>
        <h2>Detalle de clientes atendidos</h2>
        <table border="1">
            <tr>
                <th>Cliente</th><th>Clase</th><th>Tipo de usuario</th><th>Llegada min</th><th>Atención min</th><th>Salida min</th><th>Espera min</th><th>Servicio min</th><th>Total sistema min</th><th>Servidor</th>
            </tr>
            ${detailRows}
        </table>
        </body>
        </html>
    `;
    const blob = new Blob([html], { type: "application/vnd.ms-excel;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "informe-simulacion-eps.xls";
    link.click();
    URL.revokeObjectURL(url);
}

function updateDistributionControls() {
    const config = readConfig();
    const manualSum = config.priorityCounts.reduce((sum, value) => sum + value, 0);
    const manualMode = config.distributionMode === "manual";
    manualTotal.textContent = manualMode ? `${manualSum}/${config.totalClients}` : "Aleatoria";
    manualTotal.className = manualMode && manualSum !== config.totalClients ? "invalid-total" : "";
    [1, 2, 3, 4, 5].forEach((n) => {
        document.querySelector(`#p${n}`).disabled = !manualMode;
    });
}

function startSimulation() {
    clearInterval(timer);
    paused = false;
    const config = readConfig();
    if (!validateConfig(config)) return;
    resetReport();
    simulation = createSimulation(config);
    ui.eventLog.innerHTML = "";
    addLog("Se cargan los parámetros de entrada");
    assignServers();
    render();
    pauseBtn.disabled = false;
    pauseBtn.textContent = "Pausar";
    timer = setInterval(stepSimulation, simulation.config.speed);
}

form.addEventListener("submit", (event) => {
    event.preventDefault();
    startSimulation();
});

pauseBtn.addEventListener("click", () => {
    if (!simulation || simulation.finished) return;
    paused = !paused;
    pauseBtn.textContent = paused ? "Continuar" : "Pausar";
});

resetBtn.addEventListener("click", () => {
    clearInterval(timer);
    timer = null;
    paused = false;
    const config = readConfig();
    if (!validateConfig(config)) return;
    simulation = createSimulation(config);
    pauseBtn.disabled = true;
    pauseBtn.textContent = "Pausar";
    resetReport();
    render();
});

downloadReportBtn.addEventListener("click", downloadReport);

[document.querySelector("#totalClients"), ...[1, 2, 3, 4, 5].map((n) => document.querySelector(`#p${n}`))]
    .forEach((input) => input.addEventListener("input", updateDistributionControls));

document.querySelectorAll("input[name='distributionMode']")
    .forEach((input) => input.addEventListener("change", updateDistributionControls));

updateDistributionControls();
simulation = createSimulation(readConfig());
initThreeView();
render();
