/**
 * MaterialManager.js
 * Zaawansowany system zarządzania materiałami z PBR
 */

class MaterialManager {
  constructor() {
    this.loadedTextures = new Map();
    this.loadedMaterials = new Map();
    this.materialDefinitions = {};
    this.textureLoader = new THREE.TextureLoader();
    this.loadingPromises = new Map();
  }

  /**
   * Inicjalizacja - ładowanie materiałów z serwera
   */
  async init() {
    try {
      console.log('Ładowanie materiałów...');
      const response = await fetch('/api/materials');
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }
      this.materialDefinitions = await response.json();
      console.log('Materiały załadowane:', Object.keys(this.materialDefinitions).length);
      return true;
    } catch (error) {
      console.error('Błąd ładowania materiałów:', error);
      // Fallback do podstawowych materiałów
      this.materialDefinitions = {
        default: { 
          name: "Tynk", 
          color: "#f0f0f0", 
          roughness: 0.8, 
          metalness: 0.0,
          category: "walls_interior",
          price: 15.0
        }
      };
      return false;
    }
  }

  /**
   * Ładuje teksturę z cache'owaniem
   */
  async loadTexture(url) {
    if (this.loadedTextures.has(url)) {
      return this.loadedTextures.get(url);
    }

    if (this.loadingPromises.has(url)) {
      return this.loadingPromises.get(url);
    }

    const promise = new Promise((resolve) => {
      this.textureLoader.load(
        url,
        (texture) => {
          // Konfiguracja tekstury
          texture.wrapS = THREE.RepeatWrapping;
          texture.wrapT = THREE.RepeatWrapping;
          texture.generateMipmaps = true;
          texture.minFilter = THREE.LinearMipmapLinearFilter;
          texture.magFilter = THREE.LinearFilter;
          
          // Konwersja do sRGB dla map kolorów
          if (url.includes('diffuse') || url.includes('color')) {
            texture.encoding = THREE.sRGBEncoding;
          }
          
          this.loadedTextures.set(url, texture);
          this.loadingPromises.delete(url);
          resolve(texture);
        },
        undefined,
        (error) => {
          console.warn(`Nie udało się załadować tekstury: ${url}`, error);
          this.loadingPromises.delete(url);
          resolve(null); // Zwróć null zamiast błędu
        }
      );
    });

    this.loadingPromises.set(url, promise);
    return promise;
  }

  /**
   * Tworzy materiał Three.js
   */
  async createMaterial(materialId, customSettings = {}) {
    const cacheKey = `${materialId}_${JSON.stringify(customSettings)}`;
    
    if (this.loadedMaterials.has(cacheKey)) {
      return this.loadedMaterials.get(cacheKey).clone();
    }

    const def = this.materialDefinitions[materialId];
    if (!def) {
      console.warn(`Nieznany materiał: ${materialId}`);
      return new THREE.MeshStandardMaterial({ color: 0x888888 });
    }

    // Ładowanie tekstur
    const texturePromises = [
      def.diffuseMap ? this.loadTexture(def.diffuseMap) : Promise.resolve(null),
      def.normalMap ? this.loadTexture(def.normalMap) : Promise.resolve(null),
      def.roughnessMap ? this.loadTexture(def.roughnessMap) : Promise.resolve(null),
      def.aoMap ? this.loadTexture(def.aoMap) : Promise.resolve(null)
    ];

    const [diffuseMap, normalMap, roughnessMap, aoMap] = await Promise.all(texturePromises);

    // Konfiguracja powtarzania tekstur
    const repeatX = customSettings.repeatX || def.textureRepeat?.[0] || 1;
    const repeatY = customSettings.repeatY || def.textureRepeat?.[1] || 1;

    [diffuseMap, normalMap, roughnessMap, aoMap].forEach(texture => {
      if (texture) {
        texture.repeat.set(repeatX, repeatY);
      }
    });

    // Tworzenie materiału PBR
    const materialParams = {
      color: new THREE.Color(customSettings.color || def.color || 0xffffff),
      map: diffuseMap,
      normalMap: normalMap,
      roughnessMap: roughnessMap,
      aoMap: aoMap,
      roughness: customSettings.roughness !== undefined ? customSettings.roughness : (def.roughness || 0.5),
      metalness: customSettings.metalness !== undefined ? customSettings.metalness : (def.metalness || 0.0),
      transparent: def.transparent || false,
      opacity: customSettings.opacity !== undefined ? customSettings.opacity : (def.opacity || 1.0)
    };

    const material = new THREE.MeshStandardMaterial(materialParams);
    
    this.loadedMaterials.set(cacheKey, material);
    return material.clone();
  }

  /**
   * Pobiera informacje o materiale
   */
  getMaterialInfo(materialId) {
    return this.materialDefinitions[materialId] || null;
  }

  /**
   * Pobiera materiały według kategorii
   */
  getMaterialsByCategory(category) {
    return Object.entries(this.materialDefinitions)
      .filter(([id, def]) => def.category === category)
      .map(([id, def]) => ({ id, ...def }));
  }

  /**
   * Pobiera wszystkie kategorie
   */
  getCategories() {
    const categories = new Set();
    Object.values(this.materialDefinitions).forEach(def => {
      if (def.category) categories.add(def.category);
    });
    return Array.from(categories);
  }

  /**
   * Tworzy podgląd materiału (mała sfera 3D)
   */
  async createMaterialPreview(materialId, size = 100) {
    try {
      const material = await this.createMaterial(materialId);
      
      // Mała scena do podglądu
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 10);
      const renderer = new THREE.WebGLRenderer({ 
        antialias: true, 
        alpha: true,
        preserveDrawingBuffer: true 
      });
      
      renderer.setSize(size, size);
      renderer.outputEncoding = THREE.sRGBEncoding;
      renderer.physicallyCorrectLights = true;
      
      // Oświetlenie
      const hemiLight = new THREE.HemisphereLight(0xffffff, 0x444444, 0.6);
      scene.add(hemiLight);
      
      const dirLight = new THREE.DirectionalLight(0xffffff, 0.8);
      dirLight.position.set(1, 1, 1);
      scene.add(dirLight);

      // Sfera do pokazania materiału
      const geometry = new THREE.SphereGeometry(1, 32, 32);
      const mesh = new THREE.Mesh(geometry, material);
      scene.add(mesh);
      
      camera.position.z = 3;
      renderer.render(scene, camera);
      
      // Cleanup - ważne dla performance
      geometry.dispose();
      material.dispose();
      
      return renderer.domElement;
    } catch (error) {
      console.error('Błąd tworzenia podglądu materiału:', error);
      
      // Fallback - zwykły kolorowy div
      const div = document.createElement('div');
      div.style.width = size + 'px';
      div.style.height = size + 'px';
      div.style.backgroundColor = this.materialDefinitions[materialId]?.color || '#ccc';
      div.style.borderRadius = '8px';
      return div;
    }
  }

  /**
   * Oblicza koszt materiału
   */
  calculateMaterialCost(materialId, area) {
    const def = this.materialDefinitions[materialId];
    if (!def || !def.price) return 0;
    return def.price * area;
  }
}

// Globalna dostępność
window.MaterialManager = MaterialManager;