import "./styles.css";
import * as pdfjsLib from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { App } from "./app";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

new App();
