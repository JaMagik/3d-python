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

from flask import Flask, render_template, request, jsonify
import json
import io
from datetime import datetime


def create_app() -> Flask:
    """Factory method to create the Flask application."""
    app = Flask(__name__, static_folder="static", template_folder="templates")

    @app.route("/")
    def index() -> str:
        """Render the main editor interface."""
        return render_template("index.html")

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
        json_data = json.dumps(data, indent=2)

        # Generate a filename with a timestamp
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        filename = f"house_plan_{timestamp}.json"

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
            "default": {"color": 0xcccccc, "opacity": 1.0, "transparent": False},
            "brick":   {"color": 0xb5523a, "opacity": 1.0, "transparent": False},
            "wood":    {"color": 0x8b4513, "opacity": 1.0, "transparent": False},
            "glass":   {"color": 0x99ccee, "opacity": 0.5, "transparent": True}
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
            "chair":  {"w": 1, "d": 1, "h": 1.0, "color": 0x8b4513},
            "table":  {"w": 2, "d": 1, "h": 1.0, "color": 0xc0a080},
            "sofa":   {"w": 2, "d": 1, "h": 1.0, "color": 0x8b0000},
            "bed":    {"w": 2, "d": 2, "h": 1.0, "color": 0x4682b4},
            "kitchen":{"w": 3, "d": 1, "h": 1.2, "color": 0xcccccc}
        }
        return jsonify(furniture)

    @app.route("/api/roof_types", methods=["GET"])
    def api_roof_types():
        """Return a list of supported roof types for the client UI."""
        return jsonify(["none", "flat", "gable", "hip"])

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
        filename = f"house_model_{timestamp}.obj"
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
                            "area": area_m2
                        })
            floor_rooms.append(rooms)
        return jsonify(floor_rooms)

    return app


if __name__ == "__main__":
    # Only run the development server when executed directly.  In production
    # deployments (e.g. gunicorn) the create_app factory should be used.
    create_app().run(debug=True)