// Keep the VTK print image available when switching to the interactive scene.
class ContourView {
  constructor(image) {
    this.element = document.createElement('div');
    this.element.className = 'contour-view';
    this.button = document.createElement('button');
    this.button.type = 'button';
    this.button.hidden = true;
    this.frame = document.createElement('iframe');
    this.frame.setAttribute('sandbox', 'allow-scripts');
    this.scale = document.createElement('div');
    this.scale.className = 'contour-scale';
    this.minimum = document.createElement('span');
    this.maximum = document.createElement('span');
    this.caption = document.createElement('span');
    this.scale.append(this.caption, this.minimum, document.createElement('i'), this.maximum);
    image.replaceWith(this.element);
    this.element.append(this.button, image, this.frame, this.scale);
    this.button.onclick = () => {
      this.active = !this.active;
      this.display();
    };
  }

  update(runPath, image, label, unit, language, buttonLabels) {
    this.url = image.scene && '/api/codegen/scene/' + runPath + '/' +
      image.scene.split('/').map(encodeURIComponent).join('/');
    this.buttonLabels = buttonLabels || (language === 'en' ? ['Show image', 'Rotate in 3D'] : ['그림 보기', '3D로 회전']);
    this.button.hidden = !this.url;
    if (!this.url) this.active = false;
    this.frame.title = label;
    this.caption.textContent = unit ? label + ' (' + unit + ')' : label;
    const range = image.range || [image.min, image.max];
    const format = new Intl.NumberFormat(language, {maximumSignificantDigits: 6});
    this.minimum.textContent = format.format(range[0]);
    this.maximum.textContent = format.format(range[1]);
    this.display();
  }

  display() {
    this.element.classList.toggle('show-scene', Boolean(this.active));
    this.button.textContent = this.buttonLabels[this.active ? 0 : 1];
    if (this.active && this.frame.getAttribute('src') !== this.url) this.frame.src = this.url;
  }
}
