# Компоненты, лицензии и сторонние сервисы

КАДР для Windows 0.38.0 · Сведения о сборке от 14 декабря 2026 года

КАДР — независимый проект. Названия сторонних программ, платформ и товарные знаки принадлежат их владельцам. Интеграции с этими продуктами не означают партнёрства, сертификации или одобрения с их стороны.

## Компоненты установщика

- **Qt 6.11.1** (The Qt Company и участники проекта). Библиотеки для сторонних панелей загружаются динамически в отдельном процессе. Сведения о сборке и файлы лицензий находятся в `resources\ObsQt\NOTICE.txt` и `resources\ObsQt\licenses`. [Исходники Qt](https://download.qt.io/archive/qt/6.11/6.11.1/submodules/) и [материалы сборки](https://github.com/obsproject/obs-deps/tree/2026-10-23). OBS Teleprompter устанавливается отдельно и в дистрибутив КАДР не входит.

Пути ниже указаны относительно папки установки. Полные тексты лицензий и уведомления о правах авторов соответствующих компонентов имеют приоритет перед этим обзором и условиями КАДР.

- **Electron 45.3.4**. Оболочка приложения. Условия MIT и уведомления авторов находятся в `LICENSE.electron.txt`. Сведения о Chromium и входящих в него компонентах — в `LICENSES.chromium.html`. [Исходный код Electron](https://github.com/electron/electron/tree/v45.3.4).
- **FFmpeg 9.0.2 Essentials**. Самостоятельная программа обработки медиа, сборка Gyan Doshi под GNU GPL версии 3. Текст лицензии, параметры и описание — в `resources\ffmpeg\LICENSE`, `BUILD.txt` и `README.txt` в той же папке. [Исходный код FFmpeg, указанный сборщиком](https://github.com/FFmpeg/FFmpeg/tree/946fcce07b) и [страница сборок](https://www.gyan.dev/ffmpeg/builds/).
- **libobs, obs-filters и win-capture 33.0.1**. Компоненты OBS Project используются в отдельном процессе для прямого захвата игр и работы с источниками и фильтрами плагинов. Условия GNU GPL версии 2 или более поздней версии и сведения о поставке находятся в `resources\ObsRuntime\COPYING` и `resources\ObsRuntime\THIRD-PARTY.txt`. Исходные файлы адаптера и процесса КАДР помещены в `resources\ObsRuntime\HostSource`. [Код OBS Studio](https://github.com/obsproject/obs-studio/tree/33.0.1) и [сборочные материалы зависимостей](https://github.com/obsproject/obs-deps).
- **Зависимости среды libobs**. В поставку также входят библиотеки FFmpeg, x264, zlib, w32-pthreads, libcurl, SRT и librist. К ним применимы условия их правообладателей. Наличие общей папки не означает единой лицензии всех библиотек.
- **Microsoft Visual C++ Redistributable x64 v14**. Установщик может установить пакет при отсутствии необходимой среды. Применяются [условия Microsoft](https://visualstudio.microsoft.com/license-terms/).

Версии, контрольные суммы и шаги сборки указаны в [подготовке ресурсов](https://github.com/Teninz/Kadr/blob/main/desktop/prepare-resources.mjs) и [подготовке среды libobs](https://github.com/Teninz/Kadr/blob/main/desktop/prepare-obs.mjs). По вопросам соответствующего исходного кода обращайтесь к издателю, указанному в [соглашении](TERMS.md).

## Сторонние подключения

КАДР может открывать сайты и подключаться к выбранным вами сервисам. Порядок обработки данных описан в [политике КАДР](PRIVACY.md). Для подключаемых сервисов действуют их собственные условия, в том числе [условия Twitch](https://www.twitch.tv/p/legal/terms-of-service/), [политика Google и YouTube](https://policies.google.com/privacy), [политика KICK](https://kick.com/privacy-policy) и [политика GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

Плагины, которые вы устанавливаете самостоятельно, и содержимое подключаемых сайтов не входят в лицензию на КАДР. Проверяйте условия выбранного модуля, включая права на используемые изображения, музыку и другие материалы.
