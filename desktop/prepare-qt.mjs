import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {copyFile,cp,mkdir,writeFile} from 'node:fs/promises';

const run=promisify(execFile);
const release='https://github.com/obsproject/obs-deps/releases/download/2026-10-23/windows-deps-qt6-2026-10-23-x64.zip';
export async function prepareQt(resources,scratch,archive) {
  const qt=resolve(process.env.KADR_QT_ROOT || join(scratch,'qt'));
  if (!process.env.KADR_QT_ROOT) {
    const zip=await archive('qt6.zip',release,'78cd7a138464bb6edcdd3b85fcd63a5a7c69e369629963f3bc395bab74fb3f47',process.env.KADR_QT_ARCHIVE);
    await mkdir(qt,{recursive:true});
    await run('tar.exe',['-xf',zip,'-C',qt,'bin','plugins','include','lib','licenses']);
  }
  const output=join(resources,'ObsQt');
  await mkdir(join(output,'platforms'),{recursive:true});
  const source=fileURLToPath(new URL('../native/ObsQtFrontend.cpp',import.meta.url));
  const includes=['','QtCore','QtWidgets','QtGui'].map(name=>'/I'+join(qt,'include',name));
  await run('cl.exe',['/nologo','/std:c++17','/Zc:__cplusplus','/permissive-','/EHsc','/utf-8','/O2','/MD','/LD',
    ...includes,'/Fo'+join(scratch,'frontend.obj'),source,'/link','/LIBPATH:'+join(qt,'lib'),
    'Qt6Widgets.lib','Qt6Gui.lib','Qt6Core.lib','user32.lib','gdi32.lib','/OUT:'+join(output,'obs-frontend-api.dll'),'/IMPLIB:'+join(scratch,'frontend.lib')])
    .catch(e=>{throw Error('Use an x64 MSVC developer prompt to compile Qt panels. '+(e.stdout || e.message));});
  for (const name of ['Core','Gui','Widgets','Network','Svg','Xml']) {
    const file='Qt6'+name+'.dll';
    await copyFile(join(qt,'bin',file),join(output,file));
  }
  await copyFile(join(qt,'plugins/platforms/qwindows.dll'),join(output,'platforms/qwindows.dll'));
  await mkdir(join(output,'imageformats'),{recursive:true});
  await copyFile(join(qt,'plugins/imageformats/qico.dll'),join(output,'imageformats/qico.dll'));
  await copyFile(fileURLToPath(new URL('../Kadr.ico',import.meta.url)),join(output,'Kadr.ico'));
  await cp(join(qt,'licenses'),join(output,'licenses'),{recursive:true});
  await writeFile(join(output,'NOTICE.txt'),[
    'Qt 6.11.1 for Windows x64, The Qt Company and contributors. See licenses/qt6.',
    'https://download.qt.io/archive/qt/6.11/6.11.1/submodules/',
    'Build recipe: https://github.com/obsproject/obs-deps/tree/2026-10-23',
    release,'KADR adapter source: ../ObsRuntime/HostSource/ObsQtFrontend.cpp'
  ].join('\n'));
}
