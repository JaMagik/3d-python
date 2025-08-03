/**
 * MaterialSelector.js
 * UI Component dla wyboru materiałów
 */

class MaterialSelector {
  constructor(materialManager) {
    this.materialManager = materialManager;
    this.selectedMaterial = null;
    this.currentCategory = 'walls_interior';
    this.onMaterialSelect = null;
    this.modal = null;
    this.previewCache = new Map();
  }

  /**
   * Otwiera selektor materiałów
   */
  async open(currentMaterial = null, onSelect = null) {
    this.selectedMaterial = currentMaterial;
    this.onMaterialSelect = onSelect;
    
    await this.createModal();
    await this.loadMaterials();
    
    // Pokazuj modal
    document.body.appendChild(this.modal);
    this.modal.style.display = 'flex';
    
    // Fokus na wyszukiwanie
    setTimeout(() => {
      const searchInput = this.modal.querySelector('#material-search');
      if (searchInput) searchInput.focus();
    }, 100);
  }

  /**
   * Zamyka selektor
   */
  close() {
    if (this.modal && this.modal.parentNode) {
      this.modal.parentNode.removeChild(this.modal);
    }
    this.modal = null;
  }

  /**
   * Tworzy strukturę HTML modala
   */
  async createModal() {
    this.modal = document.createElement('div');
    this.modal.className = 'material-modal';
    
    const categories = this.materialManager.getCategories();
    const categoryButtons = categories.map(cat => {
      const label = this.getCategoryLabel(cat);
      const active = cat === this.currentCategory ? 'active' : '';
      return `<button class="category-btn ${active}" data-category="${cat}">${label}</button>`;
    }).join('');

    this.modal.innerHTML = `
      <div class="material-modal-content">
        <div class="material-modal-header">
          <h2>Wybierz materiał</h2>
          <button class="modal-close">&times;</button>
        </div>
        
        <div class="material-modal-body">
          <div class="material-categories">
            ${categoryButtons}
          </div>
          
          <div class="material-search">
            <input type="text" id="material-search" placeholder="Szukaj materiału...">
          </div>
          
          <div class="material-content">
            <div class="material-grid" id="material-grid">
              <div class="loading">Ładowanie materiałów...</div>
            </div>
            
            <div class="material-sidebar">
              <div class="material-preview" id="material-preview">
                <h3>Podgląd materiału</h3>
                <div class="preview-container">
                  <p>Wybierz materiał aby zobaczyć podgląd</p>
                </div>
              </div>
              
              <div class="material-properties" id="material-properties">
                <h3>Właściwości</h3>
                <div class="properties-container">
                  <p>Wybierz materiał aby zobaczyć właściwości</p>
                </div>
              </div>
            </div>
          </div>
        </div>
        
        <div class="material-modal-footer">
          <button id="cancel-material">Anuluj</button>
          <button id="apply-material" disabled>Zastosuj materiał</button>
        </div>
      </div>
    `;

    this.setupEventListeners();
  }

  /**
   * Konfiguruje event listeners
   */
  setupEventListeners() {
    const closeBtn = this.modal.querySelector('.modal-close');
    const cancelBtn = this.modal.querySelector('#cancel-material');
    
    closeBtn.addEventListener('click', () => this.close());
    cancelBtn.addEventListener('click', () => this.close());
    
    // Kliknięcie poza modalem
    this.modal.addEventListener('click', (e) => {
      if (e.target === this.modal) this.close();
    });

    // Przełączanie kategorii
    this.modal.querySelectorAll('.category-btn').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        this.modal.querySelectorAll('.category-btn').forEach(b => b.classList.remove('active'));
        e.target.classList.add('active');
        this.currentCategory = e.target.dataset.category;
        await this.loadMaterials();
      });
    });

    // Wyszukiwanie
    const searchInput = this.modal.querySelector('#material-search');
    searchInput.addEventListener('input', (e) => {
      this.filterMaterials(e.target.value);
    });

    // Zastosuj materiał
    const applyBtn = this.modal.querySelector('#apply-material');
    applyBtn.addEventListener('click', () => {
      if (this.selectedMaterial && this.onMaterialSelect) {
        this.onMaterialSelect(this.selectedMaterial);
      }
      this.close();
    });

    // ESC zamyka modal
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.modal) {
        this.close();
      }
    });
  }

  /**
   * Ładuje materiały dla aktualnej kategorii
   */
  async loadMaterials() {
    const grid = this.modal.querySelector('#material-grid');
    const materials = this.materialManager.getMaterialsByCategory(this.currentCategory);
    
    grid.innerHTML = '<div class="loading">Ładowanie materiałów...</div>';
    
    try {
      const cards = await Promise.all(
        materials.map(material => this.createMaterialCard(material))
      );
      
      grid.innerHTML = '';
      cards.forEach(card => grid.appendChild(card));
      
      if (cards.length === 0) {
        grid.innerHTML = '<div class="no-materials">Brak materiałów w tej kategorii</div>';
      }
    } catch (error) {
      console.error('Błąd ładowania materiałów:', error);
      grid.innerHTML = '<div class="error">Błąd ładowania materiałów</div>';
    }
  }

  /**
   * Tworzy kartę materiału
   */
  async createMaterialCard(material) {
    const card = document.createElement('div');
    card.className = 'material-card';
    card.dataset.materialId = material.id;
    
    if (this.selectedMaterial === material.id) {
      card.classList.add('selected');
    }

    // Struktura karty
    card.innerHTML = `
      <div class="material-thumbnail">
        <div class="loading-preview">Ładowanie...</div>
      </div>
      <div class="material-info">
        <h4>${material.name}</h4>
        <p class="material-type">${this.getTypeLabel(material.category)}</p>
        <p class="material-price">${material.price ? material.price + ' zł/m²' : 'Brak ceny'}</p>
      </div>
    `;

    // Asynchroniczne ładowanie podglądu
    this.loadPreviewForCard(card, material);

    // Event listener
    card.addEventListener('click', () => {
      this.selectMaterial(material);
    });

    return card;
  }

  /**
   * Ładuje podgląd dla karty materiału
   */
  async loadPreviewForCard(card, material) {
    const thumbnail = card.querySelector('.material-thumbnail');
    
    try {
      let previewElement;
      
      if (this.previewCache.has(material.id)) {
        previewElement = this.previewCache.get(material.id).cloneNode(true);
      } else {
        previewElement = await this.materialManager.createMaterialPreview(material.id, 80);
        // Cache tylko jeśli to canvas (nie div fallback)
        if (previewElement.tagName === 'CANVAS') {
          this.previewCache.set(material.id, previewElement.cloneNode(true));
        }
      }

      thumbnail.innerHTML = '';
      thumbnail.appendChild(previewElement);
      
    } catch (error) {
      console.warn('Nie udało się załadować podglądu dla', material.id, error);
      
      // Fallback
      thumbnail.innerHTML = `
        <div class="preview-fallback" style="background-color: ${material.color || '#ccc'}">
          ${material.name.charAt(0)}
        </div>
      `;
    }
  }

  /**
   * Wybiera materiał
   */
  selectMaterial(material) {
    // Usuń poprzednie zaznaczenie
    this.modal.querySelectorAll('.material-card').forEach(card => {
      card.classList.remove('selected');
    });

    // Zaznacz nowy
    const selectedCard = this.modal.querySelector(`[data-material-id="${material.id}"]`);
    if (selectedCard) {
      selectedCard.classList.add('selected');
    }

    this.selectedMaterial = material.id;
    
    // Aktualizuj właściwości i podgląd
    this.showMaterialProperties(material);
    this.showLargePreview(material);
    
    // Włącz przycisk zastosuj
    const applyBtn = this.modal.querySelector('#apply-material');
    applyBtn.disabled = false;
  }

  /**
   * Pokazuje właściwości materiału
   */
  showMaterialProperties(material) {
    const container = this.modal.querySelector('.properties-container');
    
    container.innerHTML = `
      <div class="property-row">
        <label>Nazwa:</label>
        <span>${material.name}</span>
      </div>
      <div class="property-row">
        <label>Kategoria:</label>
        <span>${this.getTypeLabel(material.category)}</span>
      </div>
      <div class="property-row">
        <label>Chropowatość:</label>
        <span>${material.roughness || 0.5}</span>
      </div>
      <div class="property-row">
        <label>Metaliczność:</label>
        <span>${material.metalness || 0.0}</span>
      </div>
      ${material.price ? `
        <div class="property-row">
          <label>Cena:</label>
          <span class="price">${material.price} zł/m²</span>
        </div>
      ` : ''}
      ${material.description ? `
        <div class="property-row description">
          <label>Opis:</label>
          <p>${material.description}</p>
        </div>
      ` : ''}
    `;
  }

  /**
   * Pokazuje duży podgląd materiału
   */
  async showLargePreview(material) {
    const container = this.modal.querySelector('.preview-container');
    container.innerHTML = '<div class="loading">Generowanie podglądu...</div>';
    
    try {
      const preview = await this.materialManager.createMaterialPreview(material.id, 150);
      container.innerHTML = '';
      container.appendChild(preview);
    } catch (error) {
      container.innerHTML = `
        <div class="preview-error">
          Nie udało się wygenerować podglądu
        </div>
      `;
    }
  }

  /**
   * Filtruje materiały
   */
  filterMaterials(searchTerm) {
    const cards = this.modal.querySelectorAll('.material-card');
    const term = searchTerm.toLowerCase();
    
    cards.forEach(card => {
      const name = card.querySelector('h4').textContent.toLowerCase();
      const visible = name.includes(term);
      card.style.display = visible ? 'block' : 'none';
    });
  }

  /**
   * Tłumaczy kategorie
   */
  getCategoryLabel(category) {
    const labels = {
      'walls_interior': 'Ściany wewnętrzne',
      'walls_exterior': 'Ściany zewnętrzne',
      'floors': 'Podłogi',
      'roofs': 'Dachy',
      'ceilings': 'Sufity'
    };
    return labels[category] || category;
  }

  /**
   * Tłumaczy typy
   */
  getTypeLabel(type) {
    const labels = {
      'walls_interior': 'Ściana wewnętrzna',
      'walls_exterior': 'Ściana zewnętrzna',
      'floors': 'Podłoga',
      'roofs': 'Dach'
    };
    return labels[type] || type;
  }
}

// Globalna dostępność
window.MaterialSelector = MaterialSelector;