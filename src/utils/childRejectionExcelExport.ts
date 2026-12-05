// src/utils/childRejectionExcelExport.ts
//
// Saves / shares the child-part rejection workbook (built in
// childRejectionWorkbook.ts). Same delivery as the other exports
// (qualityExcelExport, modelPartExcelExport): browser download on web,
// share sheet on Android / iOS.

import { Platform } from 'react-native';
import * as XLSX from 'xlsx-js-style';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { buildChildRejectionWorkbook, childRejectionFileName, type WorkbookInput } from './childRejectionWorkbook';

export async function exportChildRejectionsToExcel(input: WorkbookInput): Promise<void> {
  const wb = buildChildRejectionWorkbook(input);
  const fileName = childRejectionFileName(input.plant, input.process, input.month);
  if (Platform.OS === 'web') {
    XLSX.writeFile(wb, fileName, { bookType: 'xlsx' });
    return;
  }
  const base64 = XLSX.write(wb, { type: 'base64', bookType: 'xlsx' });
  const fileUri = `${FileSystem.documentDirectory}${fileName}`;
  await FileSystem.writeAsStringAsync(fileUri, base64, { encoding: FileSystem.EncodingType.Base64 });
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing is not available on this device.');
  await Sharing.shareAsync(fileUri, {
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    dialogTitle: 'Export child-part rejections',
    UTI: 'com.microsoft.excel.xlsx',
  });
}
