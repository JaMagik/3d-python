"""
Flask application for a simple house planning tool.

This application exposes a single page where users can draw walls on a 2D
grid and simultaneously see a 3D representation of their work.  The backend
itself is deliberately lightweight – all of the interaction happens on the
client side in JavaScript.  The server only serves static assets and
provides an optional export endpoint that returns the current plan as a
downloadable JSON file.

To run the application locally execute this file with Python.  It will
start a development server listening on port 5000.  Visiting
http://localhost:5000 in a browser will load the editor.

The application structure:
  flask_app/
    app.py            – this file, the Flask entrypoint
    templates/
      index.html      – HTML template for the editor
    static/
      css/style.css   – styling for the page
      js/main.js      – client‑side logic for drawing and 3D rendering

Note: This is a proof of concept.  It does not implement the entirety of the
requested feature set but lays down the basic framework upon which further
functionality can be added (e.g. prefabs, realistic materials, roofing etc.).
"""

from flask import Flask, render_template, request, jsonify, send_file
import json
import io
import os
from datetime import datetime
from werkzeug.utils import secure_filename
import uuid

# Katalog do przechowywania zapisanych projektów
PROJECTS_DIR = "saved_projects"
UPLOAD_FOLDER = 'uploads'
ALLOWED_EXTENSIONS = {'json'}

def allowed_file(filename):
    return '.' in filename and filename.rsplit('.', 1)[1].lower() in ALLOWED_EXTENSIONS

def create_app() -> Flask:
    """Factory method to create the Flask application."""
    app = Flask(__name__, static_folder="static", template_folder="templates")
    
    # Konfiguracja dla przesyłania plików
    app.config['UPLOAD_FOLDER'] = UPLOAD_FOLDER
    app.config['MAX_CONTENT_LENGTH'] = 16 * 1024 * 1024  # Max 16MB
    
    # Tworzenie katalogów jeśli nie istnieją
    os.makedirs(PROJECTS_DIR, exist_ok=True)
    os.makedirs(UPLOAD_FOLDER, exist_ok=True)

    @app.route("/")
    def index() -> str:
        """Render the main editor interface."""
        return render_template("index.html")

    @app.route("/api/save_project", methods=["POST"])
    def save_project():
        """Save the current project to server with a unique ID."""
        try:
            data = request.get_json(force=True)
            project_name = data.get('projectName', 'Untitled')
            project_id = data.get('projectId') or str(uuid.uuid4())
            
            # Dodaj metadane
            data['metadata'] = {
                'projectId': project_id,
                'projectName': project_name,
                'createdAt': data.get('metadata', {}).get('createdAt', datetime.now().isoformat()),
                'modifiedAt': datetime.now().isoformat(),
                'version': '1.0'
            }
            
            # Zapisz projekt
            filename = f"{project_id}.json"
            filepath = os.path.join(PROJECTS_DIR, filename)
            
            with open(filepath, 'w', encoding='utf-8') as f:
                json.dump(data, f, indent=2, ensure_ascii=False)
            
            return jsonify({
                'success': True,
                'projectId': project_id,
                'message': f'Projekt "{project_name}" został zapisany'
            })
            
        except Exception as e:
            return jsonify({'success': False, 'error': str(e)}), 500

    @app.route("/api/load_project/<project_id>", methods=["GET"])
    def load_project(project_id):
        """Load a saved project by ID."""
        try:
            filename = f"{project_id}.json"
            filepath = os.path.join(PROJECTS_DIR, secure_filename(filename))
            
            if not os.path.exists(filepath):
                return jsonify({'success': False, 'error': 'Projekt nie został znaleziony'}), 404
            
            with open(filepath, 'r', encoding='utf-8') as f:
                data = json.load(f)
            
            return jsonify({
                'success': True,
                'data': data
            })
            
        except Exception as e:
            return jsonify({'success': False, 'error': str(e)}), 500

    @app.route("/api/list_projects", methods=["GET"])
    def list_projects():
        """List all saved projects."""
        try:
            projects = []
            for filename in os.listdir(PROJECTS_DIR):
                if filename.endswith('.json'):
                    filepath = os.path.join(PROJECTS_DIR, filename)
                    with open(filepath, 'r', encoding='utf-8') as f:
                        data = json.load(f)
                        metadata = data.get('metadata', {})
                        projects.append({
                            'projectId': metadata.get('projectId', filename.replace('.json', '')),
                            'projectName': metadata.get('projectName', 'Untitled'),
                            'createdAt': metadata.get('createdAt', ''),
                            'modifiedAt': metadata.get('modifiedAt', ''),
                            'area': data.get('totalArea', 0)
                        })
            
            # Sortuj po dacie modyfikacji
            projects.sort(key=lambda x: x['modifiedAt'], reverse=True)
            
            return jsonify({
                'success': True,
                'projects': projects
            })
            
        except Exception as e:
            return jsonify({'success': False, 'error': str(e)}), 500

    @app.route("/api/delete_project/<project_id>", methods=["DELETE"])
    def delete_project(project_id):
        """Delete a saved project."""
        try:
            filename = f"{project_id}.json"
            filepath = os.path.join(PROJECTS_DIR, secure_filename(filename))
            
            if os.path.exists(filepath):
                os.remove(filepath)
                return jsonify({'success': True, 'message': 'Projekt został usunięty'})
            else:
                return jsonify({'success': False, 'error': 'Projekt nie został znaleziony'}), 404
                
        except Exception as e:
            return jsonify({'success': False, 'error': str(e)}), 500

    @app.route("/api/import_project", methods=["POST"])
    def import_project():
        """Import a project from uploaded JSON file."""
        try:
            if 'file' not in request.files:
                return jsonify({'success': False, 'error': 'Brak pliku'}), 400
            
            file = request.files['file']
            if file.filename == '':
                return jsonify({'success': False, 'error': 'Nie wybrano pliku'}), 400
            
            if file and allowed_file(file.filename):
                # Wczytaj dane z pliku
                file_content = file.read()
                data = json.loads(file_content)
                
                # Nadaj nowe ID dla importowanego projektu
                project_id = str(uuid.uuid4())
                data['metadata'] = data.get('metadata', {})
                data['metadata']['projectId'] = project_id
                data['metadata']['importedAt'] = datetime.now().isoformat()
                
                # Zapisz jako nowy projekt
                filename = f"{project_id}.json"
                filepath = os.path.join(PROJECTS_DIR, filename)
                
                with open(filepath, 'w', encoding='utf-8') as f:
                    json.dump(data, f, indent=2, ensure_ascii=False)
                
                return jsonify({
                    'success': True,
                    'projectId': project_id,
                    'data': data,
                    'message': 'Projekt został zaimportowany'
                })
            else:
                return jsonify({'success': False, 'error': 'Nieprawidłowy format pliku'}), 400
                
        except json.JSONDecodeError:
            return jsonify({'success': False, 'error': 'Nieprawidłowy format JSON'}), 400
        except Exception as e:
            return jsonify({'success': False, 'error': str(e)}), 500

    @app.route("/export", methods=["POST"])
    def export_plan():
        """Export the plan as a JSON file.

        The client posts a JSON body containing the current state of all floors.
        This endpoint returns the same payload with an appropriate filename
        attachment for download.
        """
        try:
            data = request.get_json(force=True)
        except Exception:
            return jsonify({"error": "Invalid JSON payload"}), 400

        # Serialize the data to a prettified JSON string
        json_data = json.dumps(data, indent=2, ensure_ascii=False)

        # Generate a filename with a timestamp
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        project_name = data.get('metadata', {}).get('projectName', 'house_plan')
        filename = f"{project_name}_{timestamp}.json"

        # Use an in‑memory bytes buffer to send the file
        buf = io.BytesIO()
        buf.write(json_data.encode("utf-8"))
        buf.seek(0)

        # Return the file as a downloadable attachment
        return (buf.getvalue(),
                200,
                {
                    "Content-Type": "application/json",
                    "Content-Disposition": f"attachment; filename={filename}"
                })

    @app.route("/api/materials", methods=["GET"])
    def api_materials():
        """Return a catalogue of available wall materials.

        Each material entry contains a colour, opacity and transparency flag.
        These values are consumed by the frontend to create Three.js materials.
        """
        materials = {
            "default": {"color": 0xcccccc, "opacity": 1.0, "transparent": False, "name": "Tynk"},
            "brick":   {"color": 0xb5523a, "opacity": 1.0, "transparent": False, "name": "Cegła"},
            "wood":    {"color": 0x8b4513, "opacity": 1.0, "transparent": False, "name": "Drewno"},
            "glass":   {"color": 0x99ccee, "opacity": 0.5, "transparent": True, "name": "Szkło"},
            "concrete": {"color": 0x808080, "opacity": 1.0, "transparent": False, "name": "Beton"},
            "stone":   {"color": 0x918e85, "opacity": 1.0, "transparent": False, "name": "Kamień"},
            "metal":   {"color": 0xb0b0b0, "opacity": 1.0, "transparent": False, "name": "Metal"},
            "plaster": {"color": 0xffffff, "opacity": 1.0, "transparent": False, "name": "Gips"}
        }
        return jsonify(materials)

    @app.route("/api/furniture", methods=["GET"])
    def api_furniture():
        """Return a catalogue of basic furniture definitions.

        Width (w) and depth (d) are expressed in grid cell units.  Height (h)
        gives a nominal height of the object for placement calculations.  The
        colour is provided as an integer for Three.js.
        """
        furniture = {
            # Salon / Pokój dzienny
            "chair":  {"w": 1, "d": 1, "h": 1.0, "color": 0x8b4513, "category": "salon", "name": "Krzesło"},
            "table":  {"w": 2, "d": 1, "h": 1.0, "color": 0xc0a080, "category": "salon", "name": "Stół"},
            "sofa":   {"w": 2, "d": 1, "h": 1.0, "color": 0x8b0000, "category": "salon", "name": "Sofa"},
            "armchair": {"w": 1, "d": 1, "h": 1.0, "color": 0x556b2f, "category": "salon", "name": "Fotel"},
            "tv_stand": {"w": 2, "d": 1, "h": 0.5, "color": 0x4a4a4a, "category": "salon", "name": "Szafka RTV"},
            "bookshelf": {"w": 1, "d": 1, "h": 2.0, "color": 0x8b4513, "category": "salon", "name": "Regał"},
            
            # Sypialnia
            "bed":    {"w": 2, "d": 2, "h": 1.0, "color": 0x4682b4, "category": "bedroom", "name": "Łóżko"},
            "wardrobe": {"w": 2, "d": 1, "h": 2.2, "color": 0x8b7355, "category": "bedroom", "name": "Szafa"},
            "nightstand": {"w": 1, "d": 1, "h": 0.6, "color": 0x8b6914, "category": "bedroom", "name": "Szafka nocna"},
            "dresser": {"w": 2, "d": 1, "h": 1.2, "color": 0x8b7355, "category": "bedroom", "name": "Komoda"},
            
            # Kuchnia
            "kitchen": {"w": 3, "d": 1, "h": 1.2, "color": 0xcccccc, "category": "kitchen", "name": "Blat kuchenny"},
            "kitchen_island": {"w": 2, "d": 1, "h": 1.0, "color": 0xeeeeee, "category": "kitchen", "name": "Wyspa"},
            "fridge": {"w": 1, "d": 1, "h": 2.0, "color": 0xf0f0f0, "category": "kitchen", "name": "Lodówka"},
            "stove": {"w": 1, "d": 1, "h": 1.0, "color": 0x3a3a3a, "category": "kitchen", "name": "Kuchenka"},
            "dishwasher": {"w": 1, "d": 1, "h": 1.0, "color": 0xd3d3d3, "category": "kitchen", "name": "Zmywarka"},
            
            # Łazienka
            "toilet": {"w": 1, "d": 1, "h": 0.8, "color": 0xffffff, "category": "bathroom", "name": "Toaleta"},
            "bathtub": {"w": 2, "d": 1, "h": 0.6, "color": 0xffffff, "category": "bathroom", "name": "Wanna"},
            "shower": {"w": 1, "d": 1, "h": 2.2, "color": 0x99ccee, "category": "bathroom", "name": "Prysznic"},
            "sink": {"w": 1, "d": 1, "h": 1.0, "color": 0xffffff, "category": "bathroom", "name": "Umywalka"},
            "washing_machine": {"w": 1, "d": 1, "h": 1.0, "color": 0xf5f5f5, "category": "bathroom", "name": "Pralka"},
            
            # Biuro
            "desk": {"w": 2, "d": 1, "h": 1.0, "color": 0x8b7355, "category": "office", "name": "Biurko"},
            "office_chair": {"w": 1, "d": 1, "h": 1.2, "color": 0x2f4f4f, "category": "office", "name": "Krzesło biurowe"},
            "filing_cabinet": {"w": 1, "d": 1, "h": 1.5, "color": 0x696969, "category": "office", "name": "Szafka na dokumenty"}
        }
        return jsonify(furniture)

    @app.route("/api/roof_types", methods=["GET"])
    def api_roof_types():
        """Return a list of supported roof types for the client UI."""
        return jsonify([
            {"value": "none", "name": "Brak"},
            {"value": "flat", "name": "Płaski"},
            {"value": "gable", "name": "Dwuspadowy"},
            {"value": "hip", "name": "Czterospadowy"},
            {"value": "shed", "name": "Jednospadowy"},
            {"value": "mansard", "name": "Mansardowy"}
        ])

    @app.route("/api/prefabs", methods=["GET"])
    def api_prefabs():
        """Return a catalogue of prefabricated room templates."""
        prefabs = {
            "garage_2x1": {
                "name": "Garaż 2×1",
                "width": 2,
                "height": 1,
                "walls": [
                    {"x": 0, "y": 0, "orientation": "h"},
                    {"x": 0, "y": 1, "orientation": "h"},
                    {"x": 0, "y": 0, "orientation": "v"},
                    {"x": 2, "y": 0, "orientation": "v"},
                    {"x": 1, "y": 0, "orientation": "v"}
                ]
            },
            "room_2x2": {
                "name": "Pokój 2×2",
                "width": 2,
                "height": 2,
                "walls": [
                    {"x": 0, "y": 0, "orientation": "h"},
                    {"x": 0, "y": 2, "orientation": "h"},
                    {"x": 0, "y": 0, "orientation": "v"},
                    {"x": 2, "y": 0, "orientation": "v"},
                    {"x": 1, "y": 0, "orientation": "h"},
                    {"x": 1, "y": 2, "orientation": "h"},
                    {"x": 0, "y": 1, "orientation": "v"},
                    {"x": 2, "y": 1, "orientation": "v"}
                ]
            },
            "bathroom_2x2": {
                "name": "Łazienka 2×2",
                "width": 2,
                "height": 2,
                "walls": [
                    {"x": 0, "y": 0, "orientation": "h"},
                    {"x": 0, "y": 2, "orientation": "h"},
                    {"x": 0, "y": 0, "orientation": "v"},
                    {"x": 2, "y": 0, "orientation": "v"},
                    {"x": 1, "y": 0, "orientation": "h"},
                    {"x": 1, "y": 2, "orientation": "h"},
                    {"x": 0, "y": 1, "orientation": "v"},
                    {"x": 2, "y": 1, "orientation": "v"}
                ],
                "furniture": [
                    {"type": "toilet", "x": 0, "y": 0},
                    {"type": "sink", "x": 1, "y": 0},
                    {"type": "shower", "x": 0, "y": 1}
                ]
            },
            "kitchen_3x2": {
                "name": "Kuchnia 3×2",
                "width": 3,
                "height": 2,
                "walls": [
                    {"x": 0, "y": 0, "orientation": "h"},
                    {"x": 0, "y": 2, "orientation": "h"},
                    {"x": 0, "y": 0, "orientation": "v"},
                    {"x": 3, "y": 0, "orientation": "v"}
                ],
                "furniture": [
                    {"type": "kitchen", "x": 0, "y": 0},
                    {"type": "fridge", "x": 2, "y": 0},
                    {"type": "stove", "x": 1, "y": 0}
                ]
            },
            "bedroom_3x3": {
                "name": "Sypialnia 3×3",
                "width": 3,
                "height": 3,
                "walls": [
                    {"x": 0, "y": 0, "orientation": "h"},
                    {"x": 0, "y": 3, "orientation": "h"},
                    {"x": 0, "y": 0, "orientation": "v"},
                    {"x": 3, "y": 0, "orientation": "v"}
                ],
                "furniture": [
                    {"type": "bed", "x": 1, "y": 1},
                    {"type": "wardrobe", "x": 0, "y": 0},
                    {"type": "nightstand", "x": 0, "y": 1},
                    {"type": "nightstand", "x": 2, "y": 1}
                ]
            },
            "living_room_4x4": {
                "name": "Salon 4×4",
                "width": 4,
                "height": 4,
                "walls": [
                    {"x": 0, "y": 0, "orientation": "h"},
                    {"x": 0, "y": 4, "orientation": "h"},
                    {"x": 0, "y": 0, "orientation": "v"},
                    {"x": 4, "y": 0, "orientation": "v"}
                ],
                "furniture": [
                    {"type": "sofa", "x": 1, "y": 2},
                    {"type": "armchair", "x": 0, "y": 2},
                    {"type": "armchair", "x": 3, "y": 2},
                    {"type": "tv_stand", "x": 1, "y": 0},
                    {"type": "table", "x": 1, "y": 1},
                    {"type": "bookshelf", "x": 0, "y": 0}
                ]
            }
        }
        return jsonify(prefabs)

    @app.route("/api/cost_estimate", methods=["POST"])
    def cost_estimate():
        """Calculate rough cost estimate for the house project."""
        try:
            data = request.get_json(force=True)
            floors = data.get('floors', [])
            grid = data.get('gridState', {})
            cell_size = float(grid.get('cellSize', 2.8))
            
            costs = {
                'walls': 0,
                'floors': 0,
                'roof': 0,
                'windows_doors': 0,
                'furniture': 0,
                'total': 0
            }
            
            # Koszt ścian (150 zł/m²)
            wall_area = 0
            for floor in floors:
                for wall in floor.get('walls', []):
                    height = float(wall.get('height', 3.0))
                    if wall.get('orientation') == 'h':
                        length = cell_size
                    else:
                        length = cell_size
                    wall_area += length * height
            costs['walls'] = wall_area * 150
            
            # Koszt podłóg (200 zł/m²)
            floor_area = data.get('totalArea', 0)
            costs['floors'] = floor_area * 200 * len(floors)
            
            # Koszt dachu (250 zł/m²)
            roof_type = data.get('roofType', 'flat')
            if roof_type != 'none':
                costs['roof'] = floor_area * 250
            
            # Koszt okien i drzwi (przybliżony)
            window_door_count = 0
            for floor in floors:
                for wall in floor.get('walls', []):
                    if wall.get('hasWindow', False):
                        window_door_count += 1
                    if wall.get('hasDoor', False):
                        window_door_count += 1
            costs['windows_doors'] = window_door_count * 1500
            
            # Koszt mebli (przybliżony)
            furniture_count = 0
            for floor in floors:
                furniture_count += len(floor.get('furniture', []))
            costs['furniture'] = furniture_count * 800
            
            costs['total'] = sum(v for k, v in costs.items() if k != 'total')
            
            return jsonify({
                'success': True,
                'costs': costs,
                'currency': 'PLN',
                'disclaimer': 'To są przybliżone koszty. Dokładny kosztorys wymaga konsultacji ze specjalistą.'
            })
            
        except Exception as e:
            return jsonify({'success': False, 'error': str(e)}), 500

    @app.route("/api/export_obj", methods=["POST"])
    def export_obj():
        """Generate a Wavefront OBJ file from the submitted plan.

        The client should post a JSON body containing the current grid state
        (with at least `cellSize`) and the array of floors.  Each floor in
        turn must define `walls` with x, y, orientation ('h' or 'v'),
        height, thickness, insulation and finish thickness values.

        The server will construct a simple rectangular prism for every wall,
        centred along its grid line, with thickness applied equally on
        either side.  Floors are offset along the Y axis by 3.2 metres per
        level.  The resulting OBJ file is returned as a text attachment.
        """
        try:
            plan = request.get_json(force=True)
            floors = plan.get('floors', [])
            grid_state = plan.get('gridState', {})
            cell_size = float(grid_state.get('cellSize', 2.8))
        except Exception:
            return jsonify({"error": "Invalid JSON payload"}), 400
        # Prepare lists to accumulate vertices and faces
        vertices = []
        faces = []
        def add_wall(floor_index, wall):
            nonlocal vertices, faces
            # compute total thickness including insulation and finish
            thickness = float(wall.get('thickness', 0.2)) + float(wall.get('insulation', 0.0)) + float(wall.get('finish', 0.0))
            height = float(wall.get('height', 3.0))
            half_thick = thickness / 2.0
            base_y = floor_index * 3.2
            # orientation-specific coordinates
            if wall.get('orientation') == 'h':
                x1 = float(wall.get('x', 0)) * cell_size
                x2 = (float(wall.get('x', 0)) + 1.0) * cell_size
                z = float(wall.get('y', 0)) * cell_size
                z1 = z - half_thick
                z2 = z + half_thick
            else:
                z1 = float(wall.get('y', 0)) * cell_size
                z2 = (float(wall.get('y', 0)) + 1.0) * cell_size
                x = float(wall.get('x', 0)) * cell_size
                x1 = x - half_thick
                x2 = x + half_thick
            y1 = base_y
            y2 = base_y + height
            # index base for vertices
            idx_base = len(vertices)
            vertices.extend([
                (x1, y1, z1),  # v1
                (x2, y1, z1),  # v2
                (x2, y1, z2),  # v3
                (x1, y1, z2),  # v4
                (x1, y2, z1),  # v5
                (x2, y2, z1),  # v6
                (x2, y2, z2),  # v7
                (x1, y2, z2),  # v8
            ])
            b = idx_base
            faces.extend([
                (b + 1, b + 2, b + 3, b + 4),  # bottom
                (b + 5, b + 6, b + 7, b + 8),  # top
                (b + 1, b + 5, b + 6, b + 2),  # side 1
                (b + 2, b + 6, b + 7, b + 3),  # side 2
                (b + 3, b + 7, b + 8, b + 4),  # side 3
                (b + 4, b + 8, b + 5, b + 1),  # side 4
            ])
        # process each floor
        for fi, floor in enumerate(floors or []):
            for wall in floor.get('walls', []):
                add_wall(fi, wall)
        # compose OBJ
        obj_lines = ["# Generated by Flask house planner"]
        for v in vertices:
            obj_lines.append(f"v {v[0]:.6f} {v[1]:.6f} {v[2]:.6f}")
        for f in faces:
            obj_lines.append(f"f {f[0]} {f[1]} {f[2]} {f[3]}")
        obj_text = "\n".join(obj_lines)
        buf = io.BytesIO()
        buf.write(obj_text.encode('utf-8'))
        buf.seek(0)
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        project_name = plan.get('metadata', {}).get('projectName', 'house_model')
        filename = f"{project_name}_{timestamp}.obj"
        return (buf.getvalue(), 200, {
            "Content-Type": "text/plain",
            "Content-Disposition": f"attachment; filename={filename}"
        })

    @app.route("/api/rooms", methods=["POST"])
    def compute_rooms():
        """Detect enclosed rooms on each floor and return their areas.

        The client sends the entire floor data and grid dimensions.  For each
        floor the server builds lookup sets of horizontal and vertical walls,
        then checks each cell to see if it is enclosed on all four sides.  A
        flood fill groups contiguous enclosed cells into rooms.  The result
        contains, for each floor, a list of rooms with their cell coordinates
        and area in square metres.
        """
        try:
            data = request.get_json(force=True)
            floors = data.get('floors', [])
            grid = data.get('gridState', {})
            cell_size = float(grid.get('cellSize', 2.8))
            seg_x = int(grid.get('segmentsX', 10))
            seg_y = int(grid.get('segmentsY', 10))
        except Exception:
            return jsonify({"error": "Invalid JSON payload"}), 400
        floor_rooms = []
        for floor in floors:
            # Build sets for quick wall lookup
            hSet = set()
            vSet = set()
            for w in floor.get('walls', []):
                if w.get('orientation') == 'h':
                    hSet.add(f"{int(w.get('x', 0))}_{int(w.get('y', 0))}")
                elif w.get('orientation') == 'v':
                    vSet.add(f"{int(w.get('x', 0))}_{int(w.get('y', 0))}")
            # Determine which cells are enclosed
            enclosed = [[False]*seg_x for _ in range(seg_y)]
            for r in range(seg_y):
                for c in range(seg_x):
                    # top, bottom, left, right
                    top_key = f"{c}_{r}"
                    bottom_key = f"{c}_{r+1}"
                    left_key = f"{c}_{r}"
                    right_key = f"{c+1}_{r}"
                    if top_key in hSet and bottom_key in hSet and left_key in vSet and right_key in vSet:
                        enclosed[r][c] = True
            # Flood fill to group cells into rooms
            visited = [[False]*seg_x for _ in range(seg_y)]
            rooms = []
            for r in range(seg_y):
                for c in range(seg_x):
                    if enclosed[r][c] and not visited[r][c]:
                        # new room
                        stack = [(r, c)]
                        room_cells = []
                        visited[r][c] = True
                        while stack:
                            rr, cc = stack.pop()
                            room_cells.append((cc, rr))  # store x,y
                            # neighbours (up, down, left, right)
                            for nr, nc in [(rr-1, cc), (rr+1, cc), (rr, cc-1), (rr, cc+1)]:
                                if 0 <= nr < seg_y and 0 <= nc < seg_x and enclosed[nr][nc] and not visited[nr][nc]:
                                    visited[nr][nc] = True
                                    stack.append((nr, nc))
                        # compute area
                        area_m2 = len(room_cells) * cell_size * cell_size
                        rooms.append({
                            "cells": room_cells,
                            "area": area_m2,
                            "roomId": f"room_{len(rooms)}",
                            "cellCount": len(room_cells)
                        })
            floor_rooms.append(rooms)
        
        # Oblicz statystyki
        total_rooms = sum(len(rooms) for rooms in floor_rooms)
        total_area = sum(room['area'] for rooms in floor_rooms for room in rooms)
        
        return jsonify({
            "floors": floor_rooms,
            "statistics": {
                "totalRooms": total_rooms,
                "totalArea": total_area,
                "averageRoomSize": total_area / total_rooms if total_rooms > 0 else 0
            }
        })

    return app


if __name__ == "__main__":
    # Only run the development server when executed directly.  In production
    # deployments (e.g. gunicorn) the create_app factory should be used.
    app = create_app()
    app.run(debug=True, port=5000)