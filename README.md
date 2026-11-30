# ImagePro 1.0

**ImagePro** is a browser-based digital image processing and analysis application. It provides tools to edit, enhance, analyze, and compare images using JavaScript and the HTML5 Canvas API.

## Download & Installation

Clone the repository:

```bash
git clone https://github.com/sbkhacks/ImagePro.git
cd ImagePro
```

## Run the Application

Start a local server:

```bash
python3 -m http.server 8000
```

Open your browser and visit:

```text
http://localhost:8000
```

You can also open `index.html` directly in your browser.

## Features

### 1. Image Processing
- Grayscale, Sepia, Negative, and Posterize.
- Box Blur, Gaussian Filter, and Median Filter.
- Sharpen and Unsharp Mask.
- Sobel, Prewitt, Laplacian, and Emboss.
- Histogram Equalization and Contrast Stretch.
- Otsu and Adaptive Thresholding.
- Erosion and Dilation.

### 2. Image Adjustments
- Brightness, Contrast, Saturation, Exposure, and Gamma.
- Interactive filter previews.
- Apply multiple filters to an image.

### 3. Image Editing
- Crop with different aspect ratios.
- Rotate and flip images.
- Resize images with aspect ratio control.
- Zoom and fit-to-screen options.

### 4. Image Analysis
- RGB and luminance histograms.
- Mean intensity, standard deviation, and entropy.
- Image dimensions and pixel inspection.
- RGB values, HEX codes, and pixel information.

### 5. Image Comparison
- MSE, PSNR, MAE, and RMSE metrics.
- Difference maps.
- Split-view comparison.
- Hold-to-compare functionality.

### 6. Import & Export
- Import images from local files.
- Drag and drop or paste images.
- Export as PNG, JPEG, and WebP.
- Export image analysis reports in JSON format.

### 7. Editing History
- Undo and redo operations.
- Restore the original image.
- View previous editing steps.

## Technologies Used

| Technology | Purpose |
|---|---|
| HTML5 | Application structure |
| CSS3 | User interface and styling |
| JavaScript | Image processing logic |
| Canvas API | Image rendering and pixel manipulation |

## Project Structure

```text
ImagePro/
├── algorithms.js    # Image processing algorithms
├── app.js           # Main application logic
├── geometry.js      # Crop, rotate, flip, and resize
├── index.html       # Application interface
└── styles.css       # Application styling
```

## Privacy

Image processing takes place locally in the browser. Images are not uploaded to an external server.

## Version

**ImagePro 1.0**