/*
 * main.js
 *
 * Client-side logic for the 2D/3D house planning application.  This script
 * manages the 2D grid editor, handles user interactions to create and
 * modify walls, keeps a per-floor data model, and synchronizes a Three.js
 * scene to visualize the plan in real time.  It also provides undo/redo,
 * wall property editing and simple prefab insertion.
 */

document.addEventListener('DOMContentLoaded', async function() {
  // Canvas and drawing context for 2D editor
  const canvas = document.getElementById('gridCanvas');
  const ctx = canvas.getContext('2d');

  // Grid state defines how the drawing is scaled from meters to pixels.
  // The grid can have different counts of segments along X (width) and Y (depth)
  const gridState = {
    cellSize: 2.8,      // real-world length of one cell in meters
    segmentsX: 10,      // number of segments along the X axis (width)
    segmentsY: 10,      // number of segments along the Y axis (depth)
    cellPixels: null,   // computed cell size in pixels (square)
    offsetX: 0,         // horizontal offset for centering the grid
    offsetY: 0          // vertical offset for centering the grid
  };

  // Material, furniture and roof catalogues are loaded from the backend.
  // They will be populated asynchronously in the init process below.
  let MATERIALS = {};
  let FURNITURE_TYPES = {};
  let ROOF_TYPES = [];

  // Preloaded GLTF models for furniture items.  Keys are model file names,
  // values are THREE.Object3D instances.  Models are loaded once when
  // catalogues are retrieved and reused for each furniture placement.
  const loadedModels = {};
  let gltfLoader = null;

  // Each floor holds its own walls, furniture and rooms arrays
  const floors = [ { walls: [], furniture: [], rooms: [] }, { walls: [], furniture: [], rooms: [] } ];
  let currentFloor = 0;

  // Undo/redo stacks store deep copies of the floors array
  let undoStack = [];
  let redoStack = [];

  // Currently selected wall for editing
  let selectedWall = null;

  // Current tool determines what happens when clicking on the grid.  By
  // default we are drawing walls.  Choosing a furniture item switches
  // the tool to 'furniture' and stores which item should be placed.
  let currentTool = 'wall';
  let currentFurnitureType = null;

  // Interior mode flag.  When true the application disables wall
  // drawing and automatically selects the furniture tool.  This allows
  // users to focus on placing furniture and decorating rooms without
  // accidentally modifying structural elements.
  let interiorMode = false;

  // Selected roof type for the building.  It will be set from the roof catalogue
  // once the backend data has been loaded.
  let roofType = 'none';

  // Visibility of each floor in the 3D view.  The user can toggle these
  // to focus on a single level while still maintaining the data for other
  // levels.  Initially all floors are visible.
  let floorVisibility = [true, true];

  /**
   * Fetch material, furniture and roof catalogues from the backend.  These
   * endpoints return JSON describing available resources.  When the data
   * arrives the corresponding global variables are updated.
   */
  async function loadCatalogues() {
    try {
      const [matRes, furnRes, roofRes] = await Promise.all([
        fetch('/api/materials'),
        fetch('/api/furniture'),
        fetch('/api/roof_types')
      ]);
      MATERIALS = await matRes.json();
      FURNITURE_TYPES = await furnRes.json();
      ROOF_TYPES = await roofRes.json();

      // Initialise GLTF loader and preload any furniture models defined in
      // the catalogue.  The loader is only available after Three.js and
      // GLTFLoader scripts have been loaded.  We delay loading models
      // until after the furniture catalogue has been retrieved to know
      // which files to request.
      if (typeof THREE.GLTFLoader !== 'undefined') {
        gltfLoader = new THREE.GLTFLoader();
        await preloadModels();
      }
    } catch (err) {
      console.error('Błąd podczas ładowania katalogów:', err);
    }
  }

  /**
   * Preload all GLTF models referenced by furniture definitions.  Models
   * are stored in the loadedModels map keyed by their file names.  If a
   * model fails to load it is set to null; in this case a simple box
   * representation will be used instead.  This function should be
   * called after FURNITURE_TYPES has been populated.
   */
  async function preloadModels() {
    const promises = [];
    Object.keys(FURNITURE_TYPES).forEach(function(type) {
      const def = FURNITURE_TYPES[type];
      if (def.model && !loadedModels[def.model]) {
        promises.push(loadModel(def.model).then(function(model) {
          loadedModels[def.model] = model;
        }));
      }
    });
    await Promise.all(promises);
  }

  /**
   * Load a GLTF model from the static/models directory.  Returns a
   * Promise that resolves with the model's scene or null if loading
   * fails.  Models are assumed to be stored under /static/models/.
   *
   * @param {string} modelFile Name of the model file (e.g. chair.glb)
   * @returns {Promise<THREE.Object3D|null>} The loaded model or null
   */
  function loadModel(modelFile) {
    return new Promise(function(resolve) {
      if (!gltfLoader) {
        resolve(null);
        return;
      }
      gltfLoader.load('/static/models/' + modelFile, function(gltf) {
        resolve(gltf.scene);
      }, undefined, function() {
        console.warn('Nie udało się załadować modelu:', modelFile);
        resolve(null);
      });
    });
  }

  /**
   * Populate the wall material selector in the property panel.  The options
   * are generated from the MATERIALS object loaded from the backend.  A
   * simple translation dictionary provides Polish labels for known keys.
   */
  function populateMaterialSelect() {
    const select = document.getElementById('prop-material');
    // Remove existing options
    while (select.firstChild) {
      select.removeChild(select.firstChild);
    }
    const labels = { default: 'Tynk', brick: 'Cegła', wood: 'Drewno', glass: 'Szkło' };
    Object.keys(MATERIALS).forEach(function(key) {
      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = labels[key] || key;
      select.appendChild(opt);
    });
  }

  /**
   * Populate the roof type selector.  Available roof types are loaded from
   * the backend.  A translation dictionary maps internal values to labels.
   */
  function populateRoofSelect() {
    const select = document.getElementById('roof-type');
    while (select.firstChild) {
      select.removeChild(select.firstChild);
    }
    const labels = { none: 'Brak', flat: 'Płaski', gable: 'Dwuspadowy', hip: 'Kopertowy' };
    ROOF_TYPES.forEach(function(type) {
      const opt = document.createElement('option');
      opt.value = type;
      opt.textContent = labels[type] || type;
      select.appendChild(opt);
    });
  }

  /**
   * Populate the furniture catalogue.  For each defined furniture type a
   * button is created that switches the tool into furniture placement mode.
   * Polish labels are provided via a translation dictionary.
   */
  function populateFurnitureButtons() {
    const container = document.getElementById('furniture-buttons');
    // Clear previous buttons
    while (container.firstChild) {
      container.removeChild(container.firstChild);
    }
    const labels = { chair: 'Krzesło', table: 'Stół', sofa: 'Sofa', bed: 'Łóżko', kitchen: 'Kuchnia' };
    Object.keys(FURNITURE_TYPES).forEach(function(type) {
      const btn = document.createElement('button');
      btn.id = 'furniture-' + type;
      btn.textContent = labels[type] || type;
      btn.className = 'furniture-btn';
      btn.addEventListener('click', function() {
        currentTool = 'furniture';
        currentFurnitureType = type;
      });
      container.appendChild(btn);
    });
  }

  /**
   * Update the displayed floor area based on the current grid size and
   * dimensions.  The area is computed as the number of segments along X and
   * Y multiplied by the square of the cell size (in metres).  The value
   * shown is for the entire current floor; if more sophisticated area
   * calculations are needed (e.g. excluding empty spaces), this function
   * could be extended.
   */
  function updateAreaDisplay() {
    // Compute the area of enclosed cells on the current floor
    const area = computeFloorArea(currentFloor);
    document.getElementById('floor-area').textContent = area.toFixed(2) + ' m²';
  }

  /**
   * Compute the usable area for a given floor by counting grid cells that
   * are enclosed by walls on all four sides.  A cell is considered
   * enclosed if there are horizontal walls above and below it and vertical
   * walls to the left and right.  The area of each enclosed cell is the
   * square of the cell size (in metres).
   *
   * @param {number} floorIndex Index of the floor to compute
   * @returns {number} Total enclosed area in square metres
   */
  function computeFloorArea(floorIndex) {
    const cellSizeM = gridState.cellSize;
    let area = 0;
    // Build sets for quick lookup of walls
    const hSet = new Set(); // horizontal walls keyed by "x_y"
    const vSet = new Set(); // vertical walls keyed by "x_y"
    floors[floorIndex].walls.forEach(function(w) {
      if (w.orientation === 'h') {
        hSet.add(w.x + '_' + w.y);
      } else if (w.orientation === 'v') {
        vSet.add(w.x + '_' + w.y);
      }
    });
    // For each interior cell check if it is enclosed
    for (let r = 0; r < gridState.segmentsY; r++) {
      for (let c = 0; c < gridState.segmentsX; c++) {
        // Top and bottom horizontal walls for cell boundaries
        const topKey = c + '_' + r;
        const bottomKey = c + '_' + (r + 1);
        // Left and right vertical walls
        const leftKey = c + '_' + r;
        const rightKey = (c + 1) + '_' + r;
        if (hSet.has(topKey) && hSet.has(bottomKey) && vSet.has(leftKey) && vSet.has(rightKey)) {
          area += cellSizeM * cellSizeM;
        }
      }
    }
    return area;
  }

  /**
   * Apply a target area specified by the user.  The desired area (in
   * square metres) is converted into a square footprint with dimensions
   * rounded to the nearest whole number of segments.  This updates both
   * segmentsX and segmentsY and redraws the grid.  Note: existing walls
   * are not automatically repositioned; for best results set the area
   * before starting a new plan.
   */
  function applyTargetArea() {
    const areaInput = document.getElementById('grid-area-input');
    const val = parseFloat(areaInput.value);
    if (!isNaN(val) && val > 0) {
      const sideMeters = Math.sqrt(val);
      const seg = Math.max(1, Math.round(sideMeters / gridState.cellSize));
      gridState.segmentsX = seg;
      gridState.segmentsY = seg;
      // Update dimension inputs to reflect the new segment count
      document.getElementById('grid-width-segments').value = seg;
      document.getElementById('grid-height-segments').value = seg;
      // Generate a rectangular skeleton for the specified footprint on the current floor
      generateSkeleton(seg, seg);
      pushState();
      draw();
      update3D();
    }
  }

  /**
   * Generate a rectangular skeleton (outer walls) for the given dimensions
   * expressed in segment counts.  Existing walls and furniture on the
   * current floor are cleared before the new outer walls are added.
   *
   * @param {number} segX Number of segments along the X axis (width)
   * @param {number} segY Number of segments along the Y axis (depth)
   */
  function generateSkeleton(segX, segY) {
    // Clear current floor
    floors[currentFloor].walls = [];
    floors[currentFloor].furniture = [];
    // Default wall properties
    const defaultWall = { height: 3.0, thickness: 0.2, material: 'default', color: houseColor, insulation: 0.0, finish: 0.0 };
    // Top and bottom horizontal walls
    for (let i = 0; i < segX; i++) {
      // Top at y = 0
      floors[currentFloor].walls.push({ x: i, y: 0, orientation: 'h', ...defaultWall });
      // Bottom at y = segY
      floors[currentFloor].walls.push({ x: i, y: segY, orientation: 'h', ...defaultWall });
    }
    // Left and right vertical walls
    for (let j = 0; j < segY; j++) {
      // Left at x = 0
      floors[currentFloor].walls.push({ x: 0, y: j, orientation: 'v', ...defaultWall });
      // Right at x = segX
      floors[currentFloor].walls.push({ x: segX, y: j, orientation: 'v', ...defaultWall });
    }
  }

  /**
   * Push the current state onto the undo stack.  This creates a deep copy
   * of the floors array so that subsequent modifications don't mutate the
   * stored history.  The redo stack is cleared upon new actions.
   */
  function pushState() {
    undoStack.push(JSON.parse(JSON.stringify(floors)));
    redoStack.length = 0;
  }

  /**
   * Determine whether a wall with the same position and orientation already
   * exists on the given floor.
   *
   * @param {number} floorIndex Index of the floor being checked
   * @param {Object} wall        Wall candidate with x, y, orientation
   * @returns {boolean}          True if an equivalent wall exists
   */
  function wallExists(floorIndex, wall) {
    return floors[floorIndex].walls.some(function(existing) {
      return existing.x === wall.x && existing.y === wall.y && existing.orientation === wall.orientation;
    });
  }

  /**
   * Find and return a wall matching the given specification on the
   * current floor.  Returns null if no match is found.
   *
   * @param {Object} wallSpec  Wall specification containing x, y, orientation
   */
  function findWall(floorIndex, wallSpec) {
    const match = floors[floorIndex].walls.find(function(existing) {
      return existing.x === wallSpec.x && existing.y === wallSpec.y && existing.orientation === wallSpec.orientation;
    });
    return match || null;
  }

  /**
   * Add a wall to the current floor and refresh the display and 3D view.
   *
   * @param {Object} wall Wall object to add
   */
  function addWall(wall) {
    floors[currentFloor].walls.push(wall);
    pushState();
    update3D();
    draw();
  }

  /**
   * Resize the canvas to fill its container.  The grid is centered and
   * scaled so that it remains square regardless of the container's aspect
   * ratio.
   */
  function resizeCanvas() {
    const container = document.getElementById('editor-container');
    canvas.width = container.clientWidth;
    canvas.height = container.clientHeight;
    draw();
  }

  // Recalculate canvas size on initial load and whenever the window is resized
  window.addEventListener('resize', resizeCanvas);
  resizeCanvas();

  /**
   * Draw the grid and all walls on the current floor.  Selected walls are
   * highlighted.
   */
  function draw() {
    // Clear the canvas
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Determine size of a cell in pixels.  Use the smaller scale so that
    // cells remain square even when the number of segments differs between
    // axes.
    const cellPixels = Math.min(canvas.width / gridState.segmentsX, canvas.height / gridState.segmentsY);
    const gridWidthPx = gridState.segmentsX * cellPixels;
    const gridHeightPx = gridState.segmentsY * cellPixels;
    const offsetX = (canvas.width - gridWidthPx) / 2;
    const offsetY = (canvas.height - gridHeightPx) / 2;
    gridState.cellPixels = cellPixels;
    gridState.offsetX = offsetX;
    gridState.offsetY = offsetY;

    // Draw grid lines
    ctx.strokeStyle = '#ddd';
    ctx.lineWidth = 1;
    // Vertical lines
    for (let i = 0; i <= gridState.segmentsX; i++) {
      const x = offsetX + i * cellPixels;
      ctx.beginPath();
      ctx.moveTo(x, offsetY);
      ctx.lineTo(x, offsetY + gridHeightPx);
      ctx.stroke();
    }
    // Horizontal lines
    for (let j = 0; j <= gridState.segmentsY; j++) {
      const y = offsetY + j * cellPixels;
      ctx.beginPath();
      ctx.moveTo(offsetX, y);
      ctx.lineTo(offsetX + gridWidthPx, y);
      ctx.stroke();
    }

    // Fill enclosed rooms with their assigned colours.  If rooms have been
    // detected and stored on the current floor, iterate through each
    // room and fill its cells with a semi‑transparent colour.  This
    // shading appears underneath walls and furniture to indicate room
    // boundaries without obscuring other elements.
    const roomList = floors[currentFloor].rooms;
    if (roomList && roomList.length > 0) {
      ctx.save();
      roomList.forEach(function(room) {
        const col = room.color || '#f5deb3';
        // Convert hex string to RGBA with low alpha
        ctx.fillStyle = col;
        // Set global alpha for translucency
        ctx.globalAlpha = 0.3;
        room.cells.forEach(function(cell) {
          const c = cell[0];
          const r = cell[1];
          const x = gridState.offsetX + c * gridState.cellPixels;
          const y = gridState.offsetY + r * gridState.cellPixels;
          ctx.fillRect(x + 1, y + 1, gridState.cellPixels - 2, gridState.cellPixels - 2);
        });
      });
      ctx.globalAlpha = 1.0;
      ctx.restore();
    }

    // Draw walls on the current floor
    floors[currentFloor].walls.forEach(function(wall) {
      const col = wall.x;
      const row = wall.y;
      // Determine start and end positions in pixels
      if (wall.orientation === 'h') {
        const x1 = offsetX + col * cellPixels;
        const y1 = offsetY + row * cellPixels;
        const x2 = offsetX + (col + 1) * cellPixels;
        const y2 = y1;
        ctx.strokeStyle = (wall === selectedWall ? '#e74c3c' : '#333');
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      } else if (wall.orientation === 'v') {
        const x1 = offsetX + col * cellPixels;
        const y1 = offsetY + row * cellPixels;
        const x2 = x1;
        const y2 = offsetY + (row + 1) * cellPixels;
        ctx.strokeStyle = (wall === selectedWall ? '#e74c3c' : '#333');
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
    });

    // Draw furniture on the current floor.  Represent each item as a
    // filled rectangle slightly inset within the occupied cells.
    floors[currentFloor].furniture.forEach(function(item) {
      const def = FURNITURE_TYPES[item.type];
      const xPx = gridState.offsetX + item.x * gridState.cellPixels + gridState.cellPixels * 0.1;
      const yPx = gridState.offsetY + item.y * gridState.cellPixels + gridState.cellPixels * 0.1;
      const wPx = def.w * gridState.cellPixels * 0.8;
      const hPx = def.d * gridState.cellPixels * 0.8;
      ctx.fillStyle = '#' + def.color.toString(16).padStart(6, '0');
      ctx.fillRect(xPx, yPx, wPx, hPx);
    });

    // Update displayed area whenever the grid is redrawn
    updateAreaDisplay();

    // Draw dimension lines and labels for the selected wall (if any) when
    // not in edit mode.  These annotations help users visualise the
    // length of a wall in metres.  Horizontal walls display a label
    // above the wall; vertical walls display the label to the left.
    if (selectedWall && !editMode) {
      drawDimensionLine(selectedWall);
    }
  }

  /**
   * Handle click events on the 2D canvas.  Depending on where the user
   * clicks relative to grid lines, this will either create new walls or
   * select existing ones.  Clicking near the centre of a cell creates
   * four walls forming a square.
   */
  canvas.addEventListener('click', function(evt) {
    const rect = canvas.getBoundingClientRect();
    const x = evt.clientX - rect.left;
    const y = evt.clientY - rect.top;

    const cp = gridState.cellPixels;
    const col = (x - gridState.offsetX) / cp;
    const row = (y - gridState.offsetY) / cp;
    // Ensure click is within grid bounds
    if (col < 0 || row < 0 || col > gridState.segmentsX || row > gridState.segmentsY) {
      return;
    }
    const colFloor = Math.floor(col);
    const rowFloor = Math.floor(row);

    // If interior mode is active, restrict interactions to furniture placement.
    if (interiorMode) {
      if (!currentFurnitureType) {
        alert('Wybierz typ mebla z listy.');
        return;
      } else {
        placeFurniture(rowFloor, colFloor);
        return;
      }
    }
    // If placing furniture via the explicit furniture tool in construction mode
    if (currentTool === 'furniture' && currentFurnitureType) {
      placeFurniture(rowFloor, colFloor);
      return;
    }
    const colFraction = col - colFloor;
    const rowFraction = row - rowFloor;
    const threshold = 0.15;
    // Centre click creates a cell outline
    if (colFraction > threshold && colFraction < 1 - threshold && rowFraction > threshold && rowFraction < 1 - threshold) {
      const up = { x: colFloor, y: rowFloor, orientation: 'h', height: 3.0, thickness: 0.2, material: 'default', color: houseColor, insulation: 0.0, finish: 0.0 };
      const left = { x: colFloor, y: rowFloor, orientation: 'v', height: 3.0, thickness: 0.2, material: 'default', color: houseColor, insulation: 0.0, finish: 0.0 };
      const right = { x: colFloor + 1, y: rowFloor, orientation: 'v', height: 3.0, thickness: 0.2, material: 'default', color: houseColor, insulation: 0.0, finish: 0.0 };
      const down = { x: colFloor, y: rowFloor + 1, orientation: 'h', height: 3.0, thickness: 0.2, material: 'default', color: houseColor, insulation: 0.0, finish: 0.0 };
      [up, left, right, down].forEach(function(w) {
        // Do not create walls outside the grid bounds
        if (w.orientation === 'h' && w.y > gridState.segmentsY) return;
        if (w.orientation === 'v' && w.x > gridState.segmentsX) return;
        if (!wallExists(currentFloor, w)) {
          floors[currentFloor].walls.push(w);
        }
      });
      pushState();
      selectedWall = null;
      update3D();
      draw();
      hideProperties();
      return;
    }
    // Click near a vertical grid line
    if (colFraction < threshold || colFraction > 1 - threshold) {
      const targetCol = (colFraction < 0.5 ? colFloor : colFloor + 1);
      const newWall = { x: targetCol, y: rowFloor, orientation: 'v', height: 3.0, thickness: 0.2, material: 'default', color: houseColor, insulation: 0.0, finish: 0.0 };
      if (!wallExists(currentFloor, newWall)) {
        addWall(newWall);
        selectedWall = newWall;
        showProperties(selectedWall);
      } else {
        selectedWall = findWall(currentFloor, newWall);
        showProperties(selectedWall);
        draw();
      }
      return;
    }
    // Click near a horizontal grid line
    if (rowFraction < threshold || rowFraction > 1 - threshold) {
      const targetRow = (rowFraction < 0.5 ? rowFloor : rowFloor + 1);
      const newWall = { x: colFloor, y: targetRow, orientation: 'h', height: 3.0, thickness: 0.2, material: 'default', color: houseColor, insulation: 0.0, finish: 0.0 };
      if (!wallExists(currentFloor, newWall)) {
        addWall(newWall);
        selectedWall = newWall;
        showProperties(selectedWall);
      } else {
        selectedWall = findWall(currentFloor, newWall);
        showProperties(selectedWall);
        draw();
      }
      return;
    }
    // Otherwise, clicked empty space; deselect any selected wall
    selectedWall = null;
    hideProperties();
    draw();
  });

  // Dragging interactions for edit mode.  When editMode is enabled the
  // user can click and drag furniture items to reposition them on the
  // grid.  Walls are not currently draggable.  These handlers run
  // independently of the wall-drawing click handler above; they rely
  // on the editMode flag to determine whether to intercept events.
  canvas.addEventListener('mousedown', function(evt) {
    if (!editMode) return;
    const rect = canvas.getBoundingClientRect();
    const x = evt.clientX - rect.left;
    const y = evt.clientY - rect.top;
    const cp = gridState.cellPixels;
    const col = Math.floor((x - gridState.offsetX) / cp);
    const row = Math.floor((y - gridState.offsetY) / cp);
    if (col < 0 || row < 0 || col >= gridState.segmentsX || row >= gridState.segmentsY) {
      return;
    }
    const index = detectFurnitureAt(row, col);
    if (index !== null) {
      draggingFurniture = index;
      const item = floors[currentFloor].furniture[index];
      // Compute offset of pointer within the furniture item
      dragOffset.dx = col - item.x;
      dragOffset.dy = row - item.y;
    }
  });
  canvas.addEventListener('mousemove', function(evt) {
    if (!editMode) return;
    if (draggingFurniture === null) return;
    const rect = canvas.getBoundingClientRect();
    const x = evt.clientX - rect.left;
    const y = evt.clientY - rect.top;
    const cp = gridState.cellPixels;
    let col = Math.floor((x - gridState.offsetX) / cp);
    let row = Math.floor((y - gridState.offsetY) / cp);
    const item = floors[currentFloor].furniture[draggingFurniture];
    const def = FURNITURE_TYPES[item.type];
    // Constrain to grid bounds, accounting for item size and offset
    col = col - dragOffset.dx;
    row = row - dragOffset.dy;
    if (col < 0) col = 0;
    if (row < 0) row = 0;
    if (col + def.w > gridState.segmentsX) col = gridState.segmentsX - def.w;
    if (row + def.d > gridState.segmentsY) row = gridState.segmentsY - def.d;
    // Check for overlap with other furniture
    let blocked = false;
    for (let i = 0; i < floors[currentFloor].furniture.length; i++) {
      if (i === draggingFurniture) continue;
      const other = floors[currentFloor].furniture[i];
      const otherDef = FURNITURE_TYPES[other.type];
      if (!(col + def.w <= other.x || other.x + otherDef.w <= col || row + def.d <= other.y || other.y + otherDef.d <= row)) {
        blocked = true;
        break;
      }
    }
    if (!blocked) {
      item.x = col;
      item.y = row;
      update3D();
      draw();
    }
  });
  canvas.addEventListener('mouseup', function(evt) {
    if (!editMode) return;
    if (draggingFurniture !== null) {
      // Finish drag operation
      pushState();
      draggingFurniture = null;
    }
  });

  /**
   * Undo the last change.  Restores the previous state from the undo stack
   * and pushes the current state onto the redo stack.
   */
  function undo() {
    if (undoStack.length === 0) {
      return;
    }
    const prev = undoStack.pop();
    redoStack.push(JSON.parse(JSON.stringify(floors)));
    // Overwrite floors array content
    floors.splice(0, floors.length, ...JSON.parse(JSON.stringify(prev)));
    selectedWall = null;
    update3D();
    draw();
    hideProperties();
  }

  /**
   * Redo the last undone change.  Moves a state from the redo stack back to
   * the undo stack and applies it.
   */
  function redo() {
    if (redoStack.length === 0) {
      return;
    }
    const next = redoStack.pop();
    undoStack.push(JSON.parse(JSON.stringify(floors)));
    floors.splice(0, floors.length, ...JSON.parse(JSON.stringify(next)));
    selectedWall = null;
    update3D();
    draw();
    hideProperties();
  }

  /**
   * Delete the selected wall from the current floor.  If no wall is
   * selected, nothing happens.
   */
  function deleteSelected() {
    if (!selectedWall) {
      return;
    }
    floors[currentFloor].walls = floors[currentFloor].walls.filter(function(w) {
      return w !== selectedWall;
    });
    pushState();
    selectedWall = null;
    update3D();
    draw();
    hideProperties();
  }

  /**
   * Change the current floor based on the floor selector.
   *
   * @param {number} index New floor index
   */
  function changeFloor(index) {
    currentFloor = index;
    selectedWall = null;
    hideProperties();
    update3D();
    draw();
  }

  // Hook up toolbar buttons.  These listeners will be attached after the
  // catalogues have been loaded.  The functions referenced (undo, redo, etc.)
  // are defined below in this file.

  /**
   * Show the property panel with values from the selected wall.
   *
   * @param {Object} wall The wall whose properties are being edited
   */
  function showProperties(wall) {
    if (!wall) {
      return;
    }
    const panel = document.getElementById('property-panel');
    panel.style.display = 'block';
    document.getElementById('prop-height').value = wall.height;
    document.getElementById('prop-thickness').value = wall.thickness;
    document.getElementById('prop-color').value = wall.color;
    document.getElementById('prop-material').value = wall.material || 'default';
    document.getElementById('prop-insulation').value = wall.insulation || 0.0;
    document.getElementById('prop-finish').value = wall.finish || 0.0;
    // Window and door flags
    document.getElementById('prop-window').checked = !!wall.hasWindow;
    document.getElementById('prop-door').checked = !!wall.hasDoor;

    // Determine the length of the contiguous wall chain this wall belongs to.
    // For horizontal walls we count adjacent segments along the X axis at
    // the same Y, and for vertical walls we count along the Y axis at
    // the same X.  This length can be edited by the user.
    const chainLength = getWallChainLength(wall);
    const lengthInput = document.getElementById('prop-length');
    if (lengthInput) {
      lengthInput.value = chainLength;
    }
  }

  /**
   * Hide the property panel.
   */
  function hideProperties() {
    document.getElementById('property-panel').style.display = 'none';
  }

  /**
   * Detect a furniture item at the specified grid coordinates on the
   * current floor.  Returns the index of the first furniture item that
   * occupies the cell at (row, col).  If none is found, returns null.
   *
   * @param {number} row Row index within the grid
   * @param {number} col Column index within the grid
   * @returns {number|null} Index of the furniture item or null
   */
  function detectFurnitureAt(row, col) {
    for (let i = 0; i < floors[currentFloor].furniture.length; i++) {
      const item = floors[currentFloor].furniture[i];
      const def = FURNITURE_TYPES[item.type];
      if (col >= item.x && col < item.x + def.w && row >= item.y && row < item.y + def.d) {
        return i;
      }
    }
    return null;
  }

  /**
   * Compute the number of contiguous wall segments connected to the given
   * wall along its orientation.  Horizontal walls are connected via
   * neighbouring horizontal segments sharing the same Y coordinate; vertical
   * walls are connected via neighbouring vertical segments sharing the same
   * X coordinate.  This function is used to initialise the length input
   * when a wall is selected.
   *
   * @param {Object} wall The wall whose chain length is being computed
   * @returns {number} The number of contiguous segments in the chain
   */
  function getWallChainLength(wall) {
    let length = 1;
    if (wall.orientation === 'h') {
      // Move left from the wall until no more contiguous horizontal walls
      let startX = wall.x;
      while (wallExists(currentFloor, { x: startX - 1, y: wall.y, orientation: 'h' })) {
        startX--;
      }
      // Move right to find the end of the chain
      let endX = wall.x;
      while (wallExists(currentFloor, { x: endX + 1, y: wall.y, orientation: 'h' })) {
        endX++;
      }
      length = endX - startX + 1;
    } else if (wall.orientation === 'v') {
      // Move downwards along Y (grid uses Y increasing downward) and up
      let startY = wall.y;
      while (wallExists(currentFloor, { x: wall.x, y: startY - 1, orientation: 'v' })) {
        startY--;
      }
      let endY = wall.y;
      while (wallExists(currentFloor, { x: wall.x, y: endY + 1, orientation: 'v' })) {
        endY++;
      }
      length = endY - startY + 1;
    }
    return length;
  }

  /**
   * Adjust the length of a contiguous wall chain to match the desired
   * number of segments.  If the requested length is greater than the
   * current length, additional segments are appended to the end of the
   * chain (to the right for horizontal, downward for vertical).  If the
   * requested length is smaller, segments are removed from the end of
   * the chain.  The selected wall remains part of the chain.
   *
   * @param {Object} wall The wall from which to derive the chain
   * @param {number} newLength The desired chain length in segments
   */
  function adjustWallChainLength(wall, newLength) {
    if (!wall) return;
    if (wall.orientation === 'h') {
      // Determine chain start and current length
      let startX = wall.x;
      while (wallExists(currentFloor, { x: startX - 1, y: wall.y, orientation: 'h' })) {
        startX--;
      }
      let endX = wall.x;
      while (wallExists(currentFloor, { x: endX + 1, y: wall.y, orientation: 'h' })) {
        endX++;
      }
      const currentLen = endX - startX + 1;
      if (newLength > currentLen) {
        // Add segments to the right end of the chain
        const needed = newLength - currentLen;
        for (let i = 0; i < needed; i++) {
          const newX = endX + 1 + i;
          // Avoid exceeding grid bounds
          if (newX >= gridState.segmentsX) break;
          const newWall = { x: newX, y: wall.y, orientation: 'h', height: wall.height, thickness: wall.thickness, material: wall.material, color: wall.color, insulation: wall.insulation || 0.0, finish: wall.finish || 0.0, hasWindow: false, hasDoor: false };
          if (!wallExists(currentFloor, newWall)) {
            floors[currentFloor].walls.push(newWall);
          }
        }
      } else if (newLength < currentLen) {
        // Remove segments from the end of the chain (rightmost)
        const removeCount = currentLen - newLength;
        for (let i = 0; i < removeCount; i++) {
          const removeX = endX - i;
          floors[currentFloor].walls = floors[currentFloor].walls.filter(function(w) {
            return !(w.orientation === 'h' && w.y === wall.y && w.x === removeX);
          });
        }
      }
    } else if (wall.orientation === 'v') {
      // Determine chain start and current length along vertical orientation
      let startY = wall.y;
      while (wallExists(currentFloor, { x: wall.x, y: startY - 1, orientation: 'v' })) {
        startY--;
      }
      let endY = wall.y;
      while (wallExists(currentFloor, { x: wall.x, y: endY + 1, orientation: 'v' })) {
        endY++;
      }
      const currentLen = endY - startY + 1;
      if (newLength > currentLen) {
        const needed = newLength - currentLen;
        for (let i = 0; i < needed; i++) {
          const newY = endY + 1 + i;
          if (newY >= gridState.segmentsY) break;
          const newWall = { x: wall.x, y: newY, orientation: 'v', height: wall.height, thickness: wall.thickness, material: wall.material, color: wall.color, insulation: wall.insulation || 0.0, finish: wall.finish || 0.0, hasWindow: false, hasDoor: false };
          if (!wallExists(currentFloor, newWall)) {
            floors[currentFloor].walls.push(newWall);
          }
        }
      } else if (newLength < currentLen) {
        const removeCount = currentLen - newLength;
        for (let i = 0; i < removeCount; i++) {
          const removeY = endY - i;
          floors[currentFloor].walls = floors[currentFloor].walls.filter(function(w) {
            return !(w.orientation === 'v' && w.x === wall.x && w.y === removeY);
          });
        }
      }
    }
  }

  /**
   * Render a dimension line with a text label indicating the length in
   * metres for the selected wall.  For horizontal walls the line is
   * drawn above the wall; for vertical walls it is drawn to the left.
   * Arrow ticks mark the start and end of the measured span.
   *
   * @param {Object} wall The wall whose length is being annotated
   */
  function drawDimensionLine(wall) {
    const ctx2 = ctx;
    const cp = gridState.cellPixels;
    const offsetX = gridState.offsetX;
    const offsetY = gridState.offsetY;
    // Determine chain bounds
    let start, end;
    if (wall.orientation === 'h') {
      let startX = wall.x;
      while (wallExists(currentFloor, { x: startX - 1, y: wall.y, orientation: 'h' })) startX--;
      let endX = wall.x;
      while (wallExists(currentFloor, { x: endX + 1, y: wall.y, orientation: 'h' })) endX++;
      start = startX;
      end = endX + 1; // end is exclusive for pixel calc
      const lengthSegs = end - start;
      const lengthM = lengthSegs * gridState.cellSize;
      // Pixel positions
      const x1 = offsetX + start * cp;
      const x2 = offsetX + end * cp;
      const y = offsetY + wall.y * cp - 8;
      // Draw main line
      ctx2.strokeStyle = '#e74c3c';
      ctx2.lineWidth = 1;
      ctx2.beginPath();
      ctx2.moveTo(x1, y);
      ctx2.lineTo(x2, y);
      ctx2.stroke();
      // Draw ticks
      const tickSize = 5;
      ctx2.beginPath();
      ctx2.moveTo(x1, y - tickSize);
      ctx2.lineTo(x1, y + tickSize);
      ctx2.moveTo(x2, y - tickSize);
      ctx2.lineTo(x2, y + tickSize);
      ctx2.stroke();
      // Draw label
      const label = lengthM.toFixed(2) + ' m';
      ctx2.fillStyle = '#e74c3c';
      ctx2.font = '12px sans-serif';
      const textWidth = ctx2.measureText(label).width;
      ctx2.fillText(label, (x1 + x2 - textWidth) / 2, y - 8);
    } else if (wall.orientation === 'v') {
      let startY = wall.y;
      while (wallExists(currentFloor, { x: wall.x, y: startY - 1, orientation: 'v' })) startY--;
      let endY = wall.y;
      while (wallExists(currentFloor, { x: wall.x, y: endY + 1, orientation: 'v' })) endY++;
      start = startY;
      end = endY + 1;
      const lengthSegs = end - start;
      const lengthM = lengthSegs * gridState.cellSize;
      const y1 = offsetY + start * cp;
      const y2 = offsetY + end * cp;
      const x = offsetX + wall.x * cp - 8;
      ctx2.strokeStyle = '#e74c3c';
      ctx2.lineWidth = 1;
      ctx2.beginPath();
      ctx2.moveTo(x, y1);
      ctx2.lineTo(x, y2);
      ctx2.stroke();
      const tickSize = 5;
      ctx2.beginPath();
      ctx2.moveTo(x - tickSize, y1);
      ctx2.lineTo(x + tickSize, y1);
      ctx2.moveTo(x - tickSize, y2);
      ctx2.lineTo(x + tickSize, y2);
      ctx2.stroke();
      const label = lengthM.toFixed(2) + ' m';
      ctx2.fillStyle = '#e74c3c';
      ctx2.font = '12px sans-serif';
      const textWidth = ctx2.measureText(label).width;
      ctx2.save();
      ctx2.translate(x - 10, (y1 + y2) / 2 + textWidth / 2);
      ctx2.rotate(-Math.PI / 2);
      ctx2.fillText(label, -textWidth / 2, 0);
      ctx2.restore();
    }
  }

  // Apply changes from the property panel to the selected wall
  document.getElementById('prop-apply').addEventListener('click', function() {
    if (!selectedWall) {
      return;
    }
    const newHeight = parseFloat(document.getElementById('prop-height').value);
    const newThickness = parseFloat(document.getElementById('prop-thickness').value);
    const newColor = document.getElementById('prop-color').value;
    const newMaterial = document.getElementById('prop-material').value;
    const newInsulation = parseFloat(document.getElementById('prop-insulation').value);
    const newFinish = parseFloat(document.getElementById('prop-finish').value);
    if (!isNaN(newHeight) && newHeight > 1) {
      selectedWall.height = newHeight;
    }
    if (!isNaN(newThickness) && newThickness > 0.01) {
      selectedWall.thickness = newThickness;
    }
    selectedWall.color = newColor;
    selectedWall.material = newMaterial;
    if (!isNaN(newInsulation) && newInsulation >= 0) {
      selectedWall.insulation = newInsulation;
    }
    if (!isNaN(newFinish) && newFinish >= 0) {
      selectedWall.finish = newFinish;
    }
    // Window and door flags
    selectedWall.hasWindow = document.getElementById('prop-window').checked;
    selectedWall.hasDoor = document.getElementById('prop-door').checked;

    // Adjust wall chain length if the user specified a new length.  Only
    // applicable for horizontal and vertical walls.  The length is
    // constrained to be at least 1 and not extend beyond the grid bounds.
    const lengthInput = document.getElementById('prop-length');
    if (lengthInput) {
      const requested = parseInt(lengthInput.value, 10);
      if (!isNaN(requested) && requested > 0) {
        const currentLength = getWallChainLength(selectedWall);
        if (requested !== currentLength) {
          adjustWallChainLength(selectedWall, requested);
        }
      }
    }
    pushState();
    update3D();
    draw();
    hideProperties();
  });

  // The prefab buttons and furniture catalogue will be populated dynamically.
  // Roof generation and floor toggles will also be wired up after loading data.

  // Three.js variables
  let scene, camera, renderer, controls;
  let floorGroups = [];

  // Keep a reference to the roof object so it can be removed on updates
  let roofObject = null;

  // Overall colour for the house.  When the user selects a new house
  // colour via the UI, this value is updated and used to recolour the
  // scene background and, optionally, all existing walls.  The default
  // value matches the initial scene background defined in init3D().
  let houseColor = '#f0f0f0';

  // Edit mode flag and drag state variables.  When editMode is true,
  // clicking and dragging on furniture items allows repositioning them
  // within the grid.  Walls are currently not draggable but can be
  // extended/contracted via the length input.
  let editMode = false;
  // Index of the furniture item currently being dragged (in floors[currentFloor].furniture), or null if none
  let draggingFurniture = null;
  // Offset between the pointer and the top-left corner of the dragged item, in cell units
  let dragOffset = { dx: 0, dy: 0 };

  /**
   * Initialize the Three.js scene, camera, renderer and controls.  This
   * function creates a new WebGL renderer in the 3D container and sets up
   * lighting.  It is called once on load.
   */
  function init3D() {
    const container = document.getElementById('view3d-container');
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0xf0f0f0);
    // Perspective camera
    const aspect = container.clientWidth / container.clientHeight;
    camera = new THREE.PerspectiveCamera(45, aspect, 0.1, 1000);
    camera.position.set(10, 10, 10);
    camera.lookAt(new THREE.Vector3(0, 0, 0));
    // Lighting: use a hemisphere light for soft ambient illumination and a
    // directional light for shadows.  This combination approximates
    // natural daylight and improves the realism of the scene.  We also
    // enable physically correct lighting and sRGB output on the renderer.
    const hemiLight = new THREE.HemisphereLight(0xffffff, 0x444444, 0.6);
    hemiLight.position.set(0, 20, 0);
    scene.add(hemiLight);
    const dirLight = new THREE.DirectionalLight(0xffffff, 0.8);
    dirLight.position.set(10, 20, 10);
    dirLight.castShadow = true;
    scene.add(dirLight);
    renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.physicallyCorrectLights = true;
    // Set renderer size and attach to DOM after initialising its
    // properties above.  The renderer has already been created with
    // preserveDrawingBuffer, sRGB encoding and physically correct lights.
    renderer.setSize(container.clientWidth, container.clientHeight);
    container.appendChild(renderer.domElement);
    // Orbit controls
    controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.1;
    controls.rotateSpeed = 0.5;
    controls.enablePan = true;
    controls.minDistance = 5;
    controls.maxDistance = 50;
    // Handle resizing
    window.addEventListener('resize', on3DResize);
    // Start animation loop
    animate();
  }

  /**
   * Resize handler for the 3D view.  Updates camera aspect and renderer
   * dimensions to match the container size.
   */
  function on3DResize() {
    const container = document.getElementById('view3d-container');
    if (!container || !renderer || !camera) return;
    camera.aspect = container.clientWidth / container.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(container.clientWidth, container.clientHeight);
  }

  /**
   * Animation loop for rendering the 3D scene.  Uses requestAnimationFrame
   * to update the controls and re-render the scene every frame.
   */
  function animate() {
    requestAnimationFrame(animate);
    if (controls) {
      controls.update();
    }
    if (renderer && scene && camera) {
      renderer.render(scene, camera);
    }
  }

  /**
   * Remove existing floor groups from the Three.js scene.  Called before
   * regenerating the 3D model to avoid accumulating old meshes.
   */
  function clear3D() {
    floorGroups.forEach(function(g) {
      scene.remove(g);
    });
    floorGroups = [];
  }

  /**
   * Generate the 3D representation of all floors and their walls.  Each
   * floor is represented by a separate group offset on the Y axis.  Walls
   * are modelled as thin box geometries oriented along the X or Z axes.
   */
  function update3D() {
    if (!scene) return;
    // Remove previous floor groups and roof
    clear3D();
    if (roofObject) {
      scene.remove(roofObject);
      roofObject = null;
    }
    const cellLen = gridState.cellSize;
    // Track bounding box for roof calculations on highest floor
    let maxFloorIndex = floors.length - 1;
    let roofBounds = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity, maxHeight: 0 };
    let overallBounds = { minX: Infinity, maxX: -Infinity, minY: 0, maxY: 0, minZ: Infinity, maxZ: -Infinity };
    floors.forEach(function(floor, floorIndex) {
      // Skip floors that are hidden in the 3D view
      if (!floorVisibility[floorIndex]) {
        return;
      }
      const group = new THREE.Group();
      // Walls
      floor.walls.forEach(function(wall) {
        // Effective thickness includes insulation and finish layers
        const thicknessTotal = wall.thickness + (wall.insulation || 0) + (wall.finish || 0);
        const width = (wall.orientation === 'h') ? cellLen : thicknessTotal;
        const depth = (wall.orientation === 'h') ? thicknessTotal : cellLen;
        const height = wall.height;
        // Determine material appearance
        const matDef = MATERIALS[wall.material || 'default'] || MATERIALS.default;
        const material = new THREE.MeshPhongMaterial({ color: matDef.color, opacity: matDef.opacity, transparent: matDef.transparent });
        const geometry = new THREE.BoxGeometry(width, height, depth);
        const mesh = new THREE.Mesh(geometry, material);
        const floorOffsetY = floorIndex * 3.2;
        if (wall.orientation === 'h') {
          mesh.position.set((wall.x + 0.5) * cellLen, floorOffsetY + height / 2, wall.y * cellLen);
          // Update roof bounds for top floor
          if (floorIndex === maxFloorIndex) {
            const x1 = wall.x * cellLen;
            const x2 = (wall.x + 1) * cellLen;
            const z = wall.y * cellLen;
            roofBounds.minX = Math.min(roofBounds.minX, x1);
            roofBounds.maxX = Math.max(roofBounds.maxX, x2);
            roofBounds.minZ = Math.min(roofBounds.minZ, z - thicknessTotal / 2);
            roofBounds.maxZ = Math.max(roofBounds.maxZ, z + thicknessTotal / 2);
            roofBounds.maxHeight = Math.max(roofBounds.maxHeight, height);
          }
        } else {
          mesh.position.set(wall.x * cellLen, floorOffsetY + height / 2, (wall.y + 0.5) * cellLen);
          if (floorIndex === maxFloorIndex) {
            const z1 = wall.y * cellLen;
            const z2 = (wall.y + 1) * cellLen;
            const x = wall.x * cellLen;
            roofBounds.minZ = Math.min(roofBounds.minZ, z1);
            roofBounds.maxZ = Math.max(roofBounds.maxZ, z2);
            roofBounds.minX = Math.min(roofBounds.minX, x - thicknessTotal / 2);
            roofBounds.maxX = Math.max(roofBounds.maxX, x + thicknessTotal / 2);
            roofBounds.maxHeight = Math.max(roofBounds.maxHeight, height);
          }
        }
        group.add(mesh);
        // Optionally add a door or window to this wall.  Doors are represented
        // as simple brown boxes and windows as translucent glass panels.  They
        // do not cut actual holes into the wall but sit in front of it for
        // visualisation purposes.
        if (wall.hasDoor) {
          const doorWidth = cellLen * 0.5;
          const doorHeight = 2.0;
          const doorGeom = new THREE.BoxGeometry(
            wall.orientation === 'h' ? doorWidth : thicknessTotal,
            doorHeight,
            wall.orientation === 'h' ? thicknessTotal : doorWidth
          );
          const doorMat = new THREE.MeshPhongMaterial({ color: 0x8b4513 });
          const doorMesh = new THREE.Mesh(doorGeom, doorMat);
          const floorOffsetY = floorIndex * 3.2;
          const xPos = (wall.orientation === 'h') ? (wall.x + 0.5) * cellLen : wall.x * cellLen;
          const zPos = (wall.orientation === 'h') ? wall.y * cellLen : (wall.y + 0.5) * cellLen;
          doorMesh.position.set(xPos, floorOffsetY + doorHeight / 2, zPos);
          group.add(doorMesh);
          // Update overall bounds
          const dbb = new THREE.Box3().setFromObject(doorMesh);
          overallBounds.minX = Math.min(overallBounds.minX, dbb.min.x);
          overallBounds.maxX = Math.max(overallBounds.maxX, dbb.max.x);
          overallBounds.minZ = Math.min(overallBounds.minZ, dbb.min.z);
          overallBounds.maxZ = Math.max(overallBounds.maxZ, dbb.max.z);
          overallBounds.maxY = Math.max(overallBounds.maxY, dbb.max.y);
        }
        if (wall.hasWindow) {
          const windowWidth = cellLen * 0.5;
          const windowHeight = 1.0;
          const windowGeom = new THREE.BoxGeometry(
            wall.orientation === 'h' ? windowWidth : thicknessTotal,
            windowHeight,
            wall.orientation === 'h' ? thicknessTotal : windowWidth
          );
          const matDefGlass = MATERIALS['glass'] || { color: 0x99ccee, opacity: 0.5, transparent: true };
          const windowMat = new THREE.MeshPhongMaterial({ color: matDefGlass.color, opacity: matDefGlass.opacity, transparent: matDefGlass.transparent });
          const windowMesh = new THREE.Mesh(windowGeom, windowMat);
          const floorOffsetY = floorIndex * 3.2;
          const xPosW = (wall.orientation === 'h') ? (wall.x + 0.5) * cellLen : wall.x * cellLen;
          const zPosW = (wall.orientation === 'h') ? wall.y * cellLen : (wall.y + 0.5) * cellLen;
          // Place the window roughly in the middle of the wall height
          windowMesh.position.set(xPosW, floorOffsetY + windowHeight / 2 + 1.0, zPosW);
          group.add(windowMesh);
          const wbb = new THREE.Box3().setFromObject(windowMesh);
          overallBounds.minX = Math.min(overallBounds.minX, wbb.min.x);
          overallBounds.maxX = Math.max(overallBounds.maxX, wbb.max.x);
          overallBounds.minZ = Math.min(overallBounds.minZ, wbb.min.z);
          overallBounds.maxZ = Math.max(overallBounds.maxZ, wbb.max.z);
          overallBounds.maxY = Math.max(overallBounds.maxY, wbb.max.y);
        }
        // Update overall bounding box
        const halfW = width / 2;
        const halfD = depth / 2;
        const centerX = mesh.position.x;
        const centerY = mesh.position.y;
        const centerZ = mesh.position.z;
        overallBounds.minX = Math.min(overallBounds.minX, centerX - halfW);
        overallBounds.maxX = Math.max(overallBounds.maxX, centerX + halfW);
        overallBounds.minZ = Math.min(overallBounds.minZ, centerZ - halfD);
        overallBounds.maxZ = Math.max(overallBounds.maxZ, centerZ + halfD);
        overallBounds.maxY = Math.max(overallBounds.maxY, centerY + height / 2);
      });
      // Furniture
      floor.furniture.forEach(function(item) {
        const def = FURNITURE_TYPES[item.type];
        // Create more detailed meshes for furniture
        let fMesh;
        const floorOffsetY = floorIndex * 3.2;
        // If a GLTF model has been preloaded for this furniture type, clone
        // it and scale it to fit within the footprint defined by the
        // furniture dimensions.  Otherwise fall back to procedural
        // primitives.
        if (def.model && loadedModels[def.model]) {
          fMesh = loadedModels[def.model].clone(true);
          // Compute bounding box to determine scaling factors
          const bbox = new THREE.Box3().setFromObject(fMesh);
          const size = new THREE.Vector3();
          bbox.getSize(size);
          // Prevent division by zero
          const sx = (def.w * cellLen) / (size.x || 1);
          const sz = (def.d * cellLen) / (size.z || 1);
          const scale = Math.min(sx, sz);
          fMesh.scale.set(scale, scale, scale);
        } else if (item.type === 'chair') {
          fMesh = createChairMesh(def, cellLen);
        } else if (item.type === 'table') {
          fMesh = createTableMesh(def, cellLen);
        } else if (item.type === 'sofa') {
          fMesh = createSofaMesh(def, cellLen);
        } else if (item.type === 'bed') {
          fMesh = createBedMesh(def, cellLen);
        } else if (item.type === 'kitchen') {
          fMesh = createKitchenMesh(def, cellLen);
        } else {
          // fallback simple box
          const geom = new THREE.BoxGeometry(def.w * cellLen * 0.8, def.h, def.d * cellLen * 0.8);
          const mat = new THREE.MeshPhongMaterial({ color: def.color });
          fMesh = new THREE.Mesh(geom, mat);
        }
        // Position the furniture at the centre of its occupied cells on the X/Z plane.
        // Y is set to the floor offset because the furniture meshes are built from y=0.
        fMesh.position.set((item.x + def.w / 2) * cellLen, floorOffsetY, (item.y + def.d / 2) * cellLen);
        group.add(fMesh);
        // Compute bounding box after positioning to update overall bounds accurately
        const bbox = new THREE.Box3().setFromObject(fMesh);
        overallBounds.minX = Math.min(overallBounds.minX, bbox.min.x);
        overallBounds.maxX = Math.max(overallBounds.maxX, bbox.max.x);
        overallBounds.minZ = Math.min(overallBounds.minZ, bbox.min.z);
        overallBounds.maxZ = Math.max(overallBounds.maxZ, bbox.max.z);
        overallBounds.maxY = Math.max(overallBounds.maxY, bbox.max.y);
      });
      scene.add(group);
      floorGroups.push(group);
    });
    // Generate roof on the top floor if required.  Rather than deriving
    // dimensions from the scattered roofBounds (which may misalign due to
    // wall thickness), compute the roof footprint directly from the
    // grid dimensions.  The width equals the total grid width along X
    // (segmentsX × cellLen) and depth equals the total grid depth along Z
    // (segmentsY × cellLen).  The roof height is set to one cell length.
    if (roofType && roofType !== 'none') {
      const width = gridState.segmentsX * cellLen;
      const depth = gridState.segmentsY * cellLen;
      const roofHeightVal = cellLen;
      let roofGeom;
      if (roofType === 'flat') {
        roofGeom = new THREE.BoxGeometry(width, 0.2, depth);
      } else if (roofType === 'gable') {
        roofGeom = createGableGeometry(width, depth, roofHeightVal);
      } else if (roofType === 'hip') {
        roofGeom = createHipGeometry(width, depth, roofHeightVal);
      }
      const roofMat = new THREE.MeshPhongMaterial({ color: 0x8c8c8c, side: THREE.DoubleSide });
      const roofMesh = new THREE.Mesh(roofGeom, roofMat);
      // Determine the maximum wall height on the top visible floor to
      // position the roof just above it
      let maxWallHeight = 0;
      if (floors[maxFloorIndex] && floors[maxFloorIndex].walls) {
        floors[maxFloorIndex].walls.forEach(function(w) {
          maxWallHeight = Math.max(maxWallHeight, w.height);
        });
      }
      const floorOffsetY = maxFloorIndex * 3.2;
      const yPos = floorOffsetY + maxWallHeight + (roofType === 'flat' ? 0.1 : roofHeightVal / 2);
      roofMesh.position.set(width / 2, yPos, depth / 2);
      roofObject = roofMesh;
      scene.add(roofObject);
    }

    // Reposition the camera to frame the entire model.  Compute the
    // centre and the largest dimension of the overall bounding box.  Then
    // place the camera on a diagonal above the centre at a distance
    // proportional to the model size.  Skip repositioning if no objects
    // have been drawn (i.e. bounds remain infinite).
    if (overallBounds.minX !== Infinity && camera && controls) {
      const cx = (overallBounds.minX + overallBounds.maxX) / 2;
      const cz = (overallBounds.minZ + overallBounds.maxZ) / 2;
      const cy = overallBounds.maxY / 2;
      const sizeX = overallBounds.maxX - overallBounds.minX;
      const sizeZ = overallBounds.maxZ - overallBounds.minZ;
      const sizeY = overallBounds.maxY - overallBounds.minY;
      const maxSize = Math.max(sizeX, sizeY, sizeZ);
      const distance = maxSize * 1.5 + 5;
      camera.position.set(cx + distance, cy + distance, cz + distance);
      controls.target.set(cx, cy, cz);
      controls.update();
    }

    // Update the scene background to reflect the global house colour.  The
    // houseColour can be changed from the toolbar and is propagated here
    // whenever the 3D model is rebuilt.  A neutral grey is used as a
    // fallback if no colour has been selected.
    if (scene) {
      try {
        scene.background = new THREE.Color(houseColor || 0xf0f0f0);
      } catch (err) {
        scene.background = new THREE.Color(0xf0f0f0);
      }
    }
  }

  /**
   * Create a gable roof geometry.  A gable roof consists of two sloping
   * planes meeting along the ridge running along the X axis.  The ends are
   * triangular vertical faces.
   *
   * @param {number} width  Length of the roof along the X axis
   * @param {number} depth  Length of the roof along the Z axis
   * @param {number} height Height of the ridge above the base
   */
  function createGableGeometry(width, depth, height) {
    const hw = width / 2;
    const hd = depth / 2;
    const vertices = new Float32Array([
      // Front slope (+Z)
      -hw, 0,  hd,   hw, 0,  hd,    0,  height, 0,
      // Back slope (-Z)
       hw, 0, -hd,  -hw, 0, -hd,    0,  height, 0,
      // Left vertical gable end
      -hw, 0, -hd,  -hw, 0,  hd,   -hw,  height, 0,
      // Right vertical gable end
       hw, 0,  hd,   hw, 0, -hd,    hw,  height, 0
    ]);
    const indices = [
      0, 1, 2,
      3, 4, 5,
      6, 7, 8,
      9, 10,11
    ];
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return geometry;
  }

  /**
   * Create a hip roof geometry (kopertowy).  A hip roof is a pyramid-like
   * structure with four sloping faces meeting at a single apex in the
   * centre.
   *
   * @param {number} width  Length along the X axis
   * @param {number} depth  Length along the Z axis
   * @param {number} height Height of the apex
   */
  function createHipGeometry(width, depth, height) {
    const hw = width / 2;
    const hd = depth / 2;
    const vertices = new Float32Array([
      -hw, 0, -hd,   hw, 0, -hd,    0,  height, 0,
       hw, 0, -hd,   hw, 0,  hd,    0,  height, 0,
       hw, 0,  hd,  -hw, 0,  hd,    0,  height, 0,
      -hw, 0,  hd,  -hw, 0, -hd,    0,  height, 0
    ]);
    const indices = [
      0, 1, 2,
      3, 4, 5,
      6, 7, 8,
      9,10,11
    ];
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return geometry;
  }

  /**
   * Create a simple chair mesh composed of a seat, backrest and four legs.
   * The dimensions are derived from the furniture definition and the size
   * of a grid cell.  Colours are taken from the furniture definition.
   *
   * @param {Object} def Furniture definition containing w, d, h and color
   * @param {number} cellLen Length of one grid cell in metres
   * @returns {THREE.Object3D} A group representing the chair
   */
  function createChairMesh(def, cellLen) {
    const group = new THREE.Group();
    const material = new THREE.MeshPhongMaterial({ color: def.color });
    const seatW = def.w * cellLen * 0.8;
    const seatD = def.d * cellLen * 0.8;
    const seatThickness = 0.05;
    const seatHeight = 0.45;
    // Seat
    const seatGeom = new THREE.BoxGeometry(seatW, seatThickness, seatD);
    const seatMesh = new THREE.Mesh(seatGeom, material);
    seatMesh.position.set(0, seatHeight, 0);
    group.add(seatMesh);
    // Backrest
    const backHeight = 0.5;
    const backThickness = 0.05;
    const backGeom = new THREE.BoxGeometry(seatW, backHeight, backThickness);
    const backMesh = new THREE.Mesh(backGeom, material);
    backMesh.position.set(0, seatHeight + backHeight / 2, -seatD / 2 + backThickness / 2);
    group.add(backMesh);
    // Legs
    const legRadius = 0.03;
    const legHeight = seatHeight;
    const legGeom = new THREE.CylinderGeometry(legRadius, legRadius, legHeight, 8);
    const legPositions = [
      [ seatW / 2 - legRadius, legHeight / 2,  seatD / 2 - legRadius ],
      [ -seatW / 2 + legRadius, legHeight / 2,  seatD / 2 - legRadius ],
      [ seatW / 2 - legRadius, legHeight / 2, -seatD / 2 + legRadius ],
      [ -seatW / 2 + legRadius, legHeight / 2, -seatD / 2 + legRadius ]
    ];
    legPositions.forEach(function(pos) {
      const legMesh = new THREE.Mesh(legGeom, material);
      legMesh.position.set(pos[0], pos[1], pos[2]);
      group.add(legMesh);
    });
    return group;
  }

  /**
   * Create a simple table mesh with a top and four legs.
   *
   * @param {Object} def Furniture definition containing w, d, h and color
   * @param {number} cellLen Length of one grid cell in metres
   */
  function createTableMesh(def, cellLen) {
    const group = new THREE.Group();
    const material = new THREE.MeshPhongMaterial({ color: def.color });
    const topW = def.w * cellLen * 0.9;
    const topD = def.d * cellLen * 0.9;
    const topThickness = 0.05;
    const topHeight = 0.75;
    // Table top
    const topGeom = new THREE.BoxGeometry(topW, topThickness, topD);
    const topMesh = new THREE.Mesh(topGeom, material);
    topMesh.position.set(0, topHeight, 0);
    group.add(topMesh);
    // Legs
    const legRadius = 0.04;
    const legHeight = topHeight;
    const legGeom = new THREE.CylinderGeometry(legRadius, legRadius, legHeight, 8);
    const legPositions = [
      [ topW / 2 - legRadius, legHeight / 2,  topD / 2 - legRadius ],
      [ -topW / 2 + legRadius, legHeight / 2,  topD / 2 - legRadius ],
      [ topW / 2 - legRadius, legHeight / 2, -topD / 2 + legRadius ],
      [ -topW / 2 + legRadius, legHeight / 2, -topD / 2 + legRadius ]
    ];
    legPositions.forEach(function(pos) {
      const legMesh = new THREE.Mesh(legGeom, material);
      legMesh.position.set(pos[0], pos[1], pos[2]);
      group.add(legMesh);
    });
    return group;
  }

  /**
   * Create a simple sofa mesh consisting of a seat, backrest and side arms.
   *
   * @param {Object} def Furniture definition and colour
   * @param {number} cellLen Cell length in metres
   */
  function createSofaMesh(def, cellLen) {
    const group = new THREE.Group();
    const material = new THREE.MeshPhongMaterial({ color: def.color });
    const seatW = def.w * cellLen * 0.9;
    const seatD = def.d * cellLen * 0.8;
    const seatHeight = 0.4;
    const seatThickness = 0.1;
    // Seat cushion
    const seatGeom = new THREE.BoxGeometry(seatW, seatThickness, seatD);
    const seatMesh = new THREE.Mesh(seatGeom, material);
    seatMesh.position.set(0, seatHeight, 0);
    group.add(seatMesh);
    // Backrest
    const backHeight = 0.6;
    const backThickness = 0.1;
    const backGeom = new THREE.BoxGeometry(seatW, backHeight, backThickness);
    const backMesh = new THREE.Mesh(backGeom, material);
    backMesh.position.set(0, seatHeight + backHeight / 2, -seatD / 2 + backThickness / 2);
    group.add(backMesh);
    // Arms
    const armWidth = 0.15;
    const armHeight = backHeight;
    const armGeom = new THREE.BoxGeometry(armWidth, armHeight, seatD);
    const leftArm = new THREE.Mesh(armGeom, material);
    leftArm.position.set(-seatW / 2 + armWidth / 2, seatHeight + armHeight / 2 - seatThickness / 2, 0);
    group.add(leftArm);
    const rightArm = new THREE.Mesh(armGeom, material);
    rightArm.position.set(seatW / 2 - armWidth / 2, seatHeight + armHeight / 2 - seatThickness / 2, 0);
    group.add(rightArm);
    return group;
  }

  /**
   * Create a simple bed mesh with a base and headboard.
   *
   * @param {Object} def Definition of the bed
   * @param {number} cellLen Cell length
   */
  function createBedMesh(def, cellLen) {
    const group = new THREE.Group();
    const material = new THREE.MeshPhongMaterial({ color: def.color });
    const baseW = def.w * cellLen * 0.9;
    const baseD = def.d * cellLen * 0.9;
    const baseHeight = 0.4;
    // Base
    const baseGeom = new THREE.BoxGeometry(baseW, baseHeight, baseD);
    const baseMesh = new THREE.Mesh(baseGeom, material);
    baseMesh.position.set(0, baseHeight / 2, 0);
    group.add(baseMesh);
    // Headboard
    const headHeight = 0.8;
    const headThickness = 0.1;
    const headGeom = new THREE.BoxGeometry(baseW, headHeight, headThickness);
    const headMesh = new THREE.Mesh(headGeom, material);
    headMesh.position.set(0, baseHeight + headHeight / 2, -baseD / 2 + headThickness / 2);
    group.add(headMesh);
    return group;
  }

  /**
   * Create a simple kitchen block mesh.  Represented as a single rectangular
   * block with the colour specified in the definition.
   *
   * @param {Object} def Definition of the kitchen module
   * @param {number} cellLen Cell length
   */
  function createKitchenMesh(def, cellLen) {
    const material = new THREE.MeshPhongMaterial({ color: def.color });
    const width = def.w * cellLen * 0.9;
    const depth = def.d * cellLen * 0.9;
    const height = 0.9;
    const geom = new THREE.BoxGeometry(width, height, depth);
    const mesh = new THREE.Mesh(geom, material);
    mesh.position.set(0, height / 2, 0);
    return mesh;
  }

  /**
   * Place a piece of furniture on the grid at the specified row and column.
   * After placement the tool resets to wall drawing mode.  Furniture items
   * occupy whole cells; ensure that the item fits within the grid bounds.
   *
   * @param {number} row Row index of the top-left cell
   * @param {number} col Column index of the top-left cell
   */
  function placeFurniture(row, col) {
    const def = FURNITURE_TYPES[currentFurnitureType];
    if (!def) return;
    // Check bounds
    if (col + def.w > gridState.segmentsX || row + def.d > gridState.segmentsY) {
      // Cannot place furniture outside grid
      return;
    }
    // Check for overlap with existing furniture on this floor
    const overlap = floors[currentFloor].furniture.some(function(item) {
      const itemDef = FURNITURE_TYPES[item.type];
      return !(col + def.w <= item.x || item.x + itemDef.w <= col || row + def.d <= item.y || item.y + itemDef.d <= row);
    });
    if (overlap) {
      return;
    }
    floors[currentFloor].furniture.push({ type: currentFurnitureType, x: col, y: row });
    pushState();
    update3D();
    draw();
    currentTool = 'wall';
    currentFurnitureType = null;
  }

  // Load catalogues from the backend, populate dynamic UI elements and
  // initialise event handlers.  Only once the data has been fetched and
  // the interface set up do we create the Three.js renderer.
  await loadCatalogues();
  populateMaterialSelect();
  populateRoofSelect();
  populateFurnitureButtons();

  // Hook up static toolbar buttons
  document.getElementById('btn-undo').addEventListener('click', undo);
  document.getElementById('btn-redo').addEventListener('click', redo);
  document.getElementById('btn-delete').addEventListener('click', deleteSelected);
  document.getElementById('floor-select').addEventListener('change', function(e) {
    changeFloor(parseInt(e.target.value, 10));
  });
  document.getElementById('btn-export').addEventListener('click', function() {
    const payload = { floors: floors };
    fetch('/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function(res) {
      return res.blob();
    }).then(function(blob) {
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'house_plan.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
    });
  });
  // Export to PDF using jsPDF.  Captures 2D top views for each floor and
  // the current 3D view, then compiles them into a multi-page PDF.
  document.getElementById('btn-export-pdf').addEventListener('click', async function() {
    // Ensure jsPDF is available
    if (!window.jspdf) {
      alert('Biblioteka jsPDF nie została załadowana.');
      return;
    }
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
    const floorImages = [];
    const originalFloor = currentFloor;
    // Capture each floor as a top view
    for (let i = 0; i < floors.length; i++) {
      changeFloor(i);
      draw();
      // Give the browser time to render
      await new Promise(resolve => setTimeout(resolve, 50));
      const dataUrl = canvas.toDataURL('image/png');
      floorImages.push({ img: dataUrl, title: i === 0 ? 'Parter' : 'Piętro' });
    }
    // Restore original floor
    changeFloor(originalFloor);
    draw();
    // Capture 3D view
    // Capture a well-framed 3D view.  Reposition the camera to a front
    // angle that frames the entire house before capturing, then restore
    // the original camera state.  See capture3DForPDF() for details.
    const view3dData = await capture3DForPDF();
    const sideViewData = await capture3DSideForPDF();
    // Assemble PDF
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const imgWidth = pageWidth - 40;
    const imgHeight = pageHeight - 80;
    floorImages.forEach(function(item, index) {
      if (index > 0) doc.addPage();
      doc.setFontSize(16);
      doc.text(item.title, 20, 30);
      doc.addImage(item.img, 'PNG', 20, 40, imgWidth, imgHeight);
    });
    // Add 3D view page
    doc.addPage();
    doc.setFontSize(16);
    doc.text('Wizualizacja 3D', 20, 30);
    doc.addImage(view3dData, 'PNG', 20, 40, imgWidth, imgHeight);
    // Add side view page
    doc.addPage();
    doc.setFontSize(16);
    doc.text('Widok z boku', 20, 30);
    doc.addImage(sideViewData, 'PNG', 20, 40, imgWidth, imgHeight);
    doc.save('projekt.pdf');
  });

  // Export the current plan as an OBJ model.  The OBJ format represents
  // each wall as a rectangular prism extruded along its grid line.  The
  // resulting file can be imported into 3D software such as Blender.
  document.getElementById('btn-export-obj').addEventListener('click', async function() {
    try {
      // Build a minimal plan object containing only the necessary
      // information for mesh generation.  We include the full floors
      // array (walls and furniture) and the gridState with cell size.
      const payload = {
        gridState: { cellSize: gridState.cellSize },
        floors: floors
      };
      const res = await fetch('/api/export_obj', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) {
        const text = await res.text();
        alert('Błąd podczas eksportu OBJ: ' + text);
        return;
      }
      const blob = await res.blob();
      // Determine filename from response header or fallback
      let filename = 'house_model.obj';
      const disposition = res.headers.get('Content-Disposition');
      if (disposition) {
        const match = disposition.match(/filename=([^;]+)/);
        if (match && match[1]) {
          filename = match[1].replace(/"/g, '');
        }
      }
      // Trigger download by creating an anchor element
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('Eksport OBJ nie powiódł się:', err);
      alert('Eksport OBJ nie powiódł się. Sprawdź konsolę przeglądarki.');
    }
  });

  // Detect enclosed rooms on each floor.  This handler sends the current
  // floor data and grid dimensions to the backend, which analyses the
  // walls to determine contiguous enclosed cells.  The returned list
  // contains area measurements for each discovered room.  The areas are
  // displayed in the toolbar under the button.
  document.getElementById('btn-detect-rooms').addEventListener('click', async function() {
    try {
      const payload = {
        gridState: {
          cellSize: gridState.cellSize,
          segmentsX: gridState.segmentsX,
          segmentsY: gridState.segmentsY
        },
        floors: floors
      };
      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) {
        const text = await res.text();
        console.error('Błąd podczas analizy pomieszczeń:', text);
        alert('Analiza pomieszczeń nie powiodła się.');
        return;
      }
      const rooms = await res.json();
      const info = document.getElementById('rooms-info');
      // Assign rooms to the floors array with default names and colours
      rooms.forEach(function(floorRooms, floorIndex) {
        // Create the rooms array if not present
        if (!floors[floorIndex].rooms) floors[floorIndex].rooms = [];
        floors[floorIndex].rooms = floorRooms.map(function(room, idx) {
          return {
            cells: room.cells,
            area: room.area,
            name: floors[floorIndex].rooms && floors[floorIndex].rooms[idx] ? floors[floorIndex].rooms[idx].name || '' : '',
            color: floors[floorIndex].rooms && floors[floorIndex].rooms[idx] ? floors[floorIndex].rooms[idx].color || '#f5deb3' : '#f5deb3'
          };
        });
      });
      // Re-render the grid to display room colours
      draw();
      // Build an interactive list of rooms for the current floor
      while (info.firstChild) info.removeChild(info.firstChild);
      const currentRooms = floors[currentFloor].rooms || [];
      currentRooms.forEach(function(room, idx) {
        const container = document.createElement('div');
        container.className = 'room-item';
        const label = document.createElement('label');
        label.textContent = 'Pomieszczenie ' + (idx + 1) + ' (' + room.area.toFixed(2) + ' m²):';
        label.style.display = 'block';
        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.placeholder = 'Nazwa';
        nameInput.value = room.name || '';
        nameInput.style.width = '100%';
        nameInput.addEventListener('change', function(e) {
          room.name = e.target.value;
        });
        const colorInput = document.createElement('input');
        colorInput.type = 'color';
        colorInput.value = room.color || '#f5deb3';
        colorInput.style.marginTop = '4px';
        colorInput.addEventListener('change', function(e) {
          room.color = e.target.value;
          draw();
        });
        container.appendChild(label);
        container.appendChild(nameInput);
        container.appendChild(colorInput);
        info.appendChild(container);
      });
    } catch (err) {
      console.error('Analiza pomieszczeń zakończona błędem:', err);
      alert('Analiza pomieszczeń zakończyła się błędem.');
    }
  });
  // Grid cell size input
  const gridInput = document.getElementById('grid-size-input');
  gridInput.addEventListener('change', function() {
    const value = parseFloat(gridInput.value);
    if (!isNaN(value) && value > 0.5) {
      gridState.cellSize = value;
      update3D();
      updateAreaDisplay();
    }
  });
  // Grid dimension inputs
  const gridWidthInput = document.getElementById('grid-width-segments');
  const gridHeightInput = document.getElementById('grid-height-segments');
  gridWidthInput.addEventListener('change', function() {
    const val = parseInt(gridWidthInput.value, 10);
    if (!isNaN(val) && val > 0) {
      gridState.segmentsX = val;
      draw();
      update3D();
      updateAreaDisplay();
    }
  });
  gridHeightInput.addEventListener('change', function() {
    const val = parseInt(gridHeightInput.value, 10);
    if (!isNaN(val) && val > 0) {
      gridState.segmentsY = val;
      draw();
      update3D();
      updateAreaDisplay();
    }
  });
  // Apply target area button
  document.getElementById('btn-apply-area').addEventListener('click', function() {
    applyTargetArea();
    updateAreaDisplay();
  });
  // Prefab buttons
  document.getElementById('prefab-garage').addEventListener('click', function() {
    const startCol = 1;
    const startRow = 1;
    const width = 2;
    const height = 1;
    for (let i = 0; i < width; i++) {
      const topWall = { x: startCol + i, y: startRow, orientation: 'h', height: 3.0, thickness: 0.2, material: 'default', color: houseColor, insulation: 0.0, finish: 0.0 };
      const bottomWall = { x: startCol + i, y: startRow + height, orientation: 'h', height: 3.0, thickness: 0.2, material: 'default', color: houseColor, insulation: 0.0, finish: 0.0 };
      if (!wallExists(currentFloor, topWall)) floors[currentFloor].walls.push(topWall);
      if (!wallExists(currentFloor, bottomWall)) floors[currentFloor].walls.push(bottomWall);
    }
    for (let j = 0; j < height; j++) {
      const leftWall = { x: startCol, y: startRow + j, orientation: 'v', height: 3.0, thickness: 0.2, material: 'default', color: houseColor, insulation: 0.0, finish: 0.0 };
      const rightWall = { x: startCol + width, y: startRow + j, orientation: 'v', height: 3.0, thickness: 0.2, material: 'default', color: houseColor, insulation: 0.0, finish: 0.0 };
      if (!wallExists(currentFloor, leftWall)) floors[currentFloor].walls.push(leftWall);
      if (!wallExists(currentFloor, rightWall)) floors[currentFloor].walls.push(rightWall);
    }
    pushState();
    update3D();
    draw();
    hideProperties();
    updateAreaDisplay();
  });
  document.getElementById('prefab-room2x2').addEventListener('click', function() {
    const startCol = 3;
    const startRow = 3;
    const width = 2;
    const height = 2;
    for (let i = 0; i < width; i++) {
      const topWall = { x: startCol + i, y: startRow, orientation: 'h', height: 3.0, thickness: 0.2, material: 'default', color: houseColor, insulation: 0.0, finish: 0.0 };
      const bottomWall = { x: startCol + i, y: startRow + height, orientation: 'h', height: 3.0, thickness: 0.2, material: 'default', color: houseColor, insulation: 0.0, finish: 0.0 };
      if (!wallExists(currentFloor, topWall)) floors[currentFloor].walls.push(topWall);
      if (!wallExists(currentFloor, bottomWall)) floors[currentFloor].walls.push(bottomWall);
    }
    for (let j = 0; j < height; j++) {
      const leftWall = { x: startCol, y: startRow + j, orientation: 'v', height: 3.0, thickness: 0.2, material: 'default', color: houseColor, insulation: 0.0, finish: 0.0 };
      const rightWall = { x: startCol + width, y: startRow + j, orientation: 'v', height: 3.0, thickness: 0.2, material: 'default', color: houseColor, insulation: 0.0, finish: 0.0 };
      if (!wallExists(currentFloor, leftWall)) floors[currentFloor].walls.push(leftWall);
      if (!wallExists(currentFloor, rightWall)) floors[currentFloor].walls.push(rightWall);
    }
    pushState();
    update3D();
    draw();
    hideProperties();
    updateAreaDisplay();
  });
  // Roof generation
  document.getElementById('btn-generate-roof').addEventListener('click', function() {
    const select = document.getElementById('roof-type');
    roofType = select.value;
    update3D();
  });
  // Floor visibility toggles
  document.getElementById('toggle-floor-0').addEventListener('change', function(e) {
    floorVisibility[0] = e.target.checked;
    update3D();
  });
  document.getElementById('toggle-floor-1').addEventListener('change', function(e) {
    floorVisibility[1] = e.target.checked;
    update3D();
  });

  // Toggle edit mode.  When enabled, the user can drag furniture items
  // around the grid using the mouse.  The button text reflects the
  // current state.
  const editBtn = document.getElementById('btn-edit-mode');
  editBtn.addEventListener('click', function() {
    editMode = !editMode;
    editBtn.textContent = 'Tryb edycji: ' + (editMode ? 'on' : 'off');
    // Reset any ongoing drag operation when toggling
    draggingFurniture = null;
  });

  /**
   * Capture a front-facing 3D view of the current scene for inclusion in
   * the exported PDF.  The camera is temporarily repositioned to a
   * location that frames the entire model from a diagonal front view.
   * After rendering the scene and obtaining a data URL, the camera is
   * restored to its original position and target to avoid disrupting
   * the user's view.
   *
   * @returns {Promise<string>} A promise resolving to a PNG data URL
   */
  async function capture3DForPDF() {
    if (!scene || !camera || !renderer || !controls) {
      return renderer.domElement.toDataURL('image/png');
    }
    // Save current camera position and target
    const prevPos = camera.position.clone();
    const prevTarget = controls.target.clone();
    // Compute bounding box of all visible objects
    const bbox = new THREE.Box3().setFromObject(scene);
    const center = new THREE.Vector3();
    bbox.getCenter(center);
    const size = new THREE.Vector3();
    bbox.getSize(size);
    // Place the camera at an offset that looks towards the centre from a
    // diagonal front angle.  The offsets are scaled relative to the
    // largest dimension to ensure a consistent framing regardless of
    // model size.
    const maxDim = Math.max(size.x, size.y, size.z);
    const offset = maxDim * 1.8 + 5;
    camera.position.set(center.x + offset, center.y + offset, center.z + offset);
    controls.target.copy(center);
    controls.update();
    // Render and capture
    renderer.render(scene, camera);
    // Wait for the frame to complete
    await new Promise(resolve => setTimeout(resolve, 50));
    const dataUrl = renderer.domElement.toDataURL('image/png');
    // Restore camera
    camera.position.copy(prevPos);
    controls.target.copy(prevTarget);
    controls.update();
    renderer.render(scene, camera);
    return dataUrl;
  }

  /**
   * Capture a side-facing 3D view of the current scene for PDF export.
   * Similar to capture3DForPDF() but positions the camera on the
   * positive X axis looking toward the centre of the model.
   *
   * @returns {Promise<string>} A promise resolving to a PNG data URL
   */
  async function capture3DSideForPDF() {
    if (!scene || !camera || !renderer || !controls) {
      return renderer.domElement.toDataURL('image/png');
    }
    const prevPos = camera.position.clone();
    const prevTarget = controls.target.clone();
    const bbox = new THREE.Box3().setFromObject(scene);
    const center = new THREE.Vector3();
    bbox.getCenter(center);
    const size = new THREE.Vector3();
    bbox.getSize(size);
    const maxDim = Math.max(size.x, size.y, size.z);
    const offset = maxDim * 1.8 + 5;
    // Place camera along +X axis
    camera.position.set(center.x + offset, center.y + offset, center.z);
    controls.target.copy(center);
    controls.update();
    renderer.render(scene, camera);
    await new Promise(resolve => setTimeout(resolve, 50));
    const dataUrl = renderer.domElement.toDataURL('image/png');
    camera.position.copy(prevPos);
    controls.target.copy(prevTarget);
    controls.update();
    renderer.render(scene, camera);
    return dataUrl;
  }

  // Respond to changes in the house colour input.  When the user selects
  // a new colour for the house, update the global houseColor variable,
  // recolour all existing walls and refresh both the 2D and 3D views.
  document.getElementById('house-color-input').addEventListener('change', function(e) {
    houseColor = e.target.value;
    // Apply the new colour to every existing wall.  Each wall retains
    // its other properties (height, thickness, material, etc.) but
    // adopts the new colour unless the user later overrides it via
    // the property panel.
    floors.forEach(function(floor) {
      floor.walls.forEach(function(w) {
        w.color = houseColor;
      });
    });
    update3D();
    draw();
  });

  // Toggle between exterior construction mode and interior decoration mode.
  // In interior mode walls cannot be drawn; the current tool is set to
  // 'furniture' and the user must choose a furniture type before placing
  // anything.  Exiting interior mode resets the tool to 'wall'.
  document.getElementById('btn-toggle-mode').addEventListener('click', function() {
    interiorMode = !interiorMode;
    this.textContent = 'Tryb wnętrza: ' + (interiorMode ? 'on' : 'off');
    if (interiorMode) {
      // When entering interior mode automatically select the first furniture type
      currentTool = 'furniture';
      const types = Object.keys(FURNITURE_TYPES);
      currentFurnitureType = types.length > 0 ? types[0] : null;
    } else {
      currentTool = 'wall';
      currentFurnitureType = null;
    }
  });

  // Finally initialize the Three.js scene and draw the initial view
  init3D();
  update3D();
  draw();
  updateAreaDisplay();
});