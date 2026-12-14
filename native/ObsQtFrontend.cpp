// Separate frontend for QWidget plugins. Runs only in the plugin's host process.
#include <QApplication>
#include <QDockWidget>
#include <QDir>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QMainWindow>
#include <QIcon>
#include <QMenuBar>
#include <QSettings>
#include <QScrollArea>
#include <QTimer>
#include <QWindow>
#include <QPointer>
#include <QStatusBar>
#include <atomic>
#include <qt_windows.h>

#define API extern "C" __declspec(dllexport)
using Listener = void (*)(int, void *);
using Notify = void (*)(int);
using Poll = int (*)();
// Public obs_frontend_event ABI, frontend/api/obs-frontend-api.h (33.0.1).
enum Event { RecordingStarted=5, RecordingStopped=7, Exit=17, FinishedLoading=26,
             RecordingPaused=27, RecordingUnpaused=28 };
static QList<QPair<Listener,void *>> listeners;
static QMap<QString,QPointer<QDockWidget>> docks;
static QApplication *app;
static QMainWindow *window;
static QSettings *layout;
static std::atomic<int> state{0};
static std::atomic<Notify> notify{nullptr};
static bool probing, ru, exiting;
static HWND container;
static Qt::WindowFlags separateFlags;
static QByteArray separateGeometry;
static RECT box;
static void detach(bool show) {
    if(!container) return;
    container=nullptr;
    auto h=reinterpret_cast<HWND>(window->winId());
    window->hide();
    SetWindowLongPtr(h,GWLP_HWNDPARENT,0);
    window->setWindowFlags(separateFlags);
    window->setAttribute(Qt::WA_ShowWithoutActivating,false);
    window->menuBar()->show();
    window->statusBar()->show();
    window->restoreGeometry(separateGeometry);
    if(show) window->show();
}
// A native owned tool window stays above the GPU-composited Electron surface.
// Follow the dock's client rectangle without taking focus or global topmost.
static void syncDock() {
    if(!container) return;
    if(!IsWindow(container)) {app->quit();return;}
    RECT client;
    GetClientRect(container,&client);
    if(!IsWindowVisible(container) || IsIconic(container) || !box.right || !box.bottom ||
       box.left+box.right>client.right+1 || box.top+box.bottom>client.bottom+1) {
        if(window->isVisible()) window->hide();
        return;
    }
    HWND h=reinterpret_cast<HWND>(window->winId());
    POINT at={box.left,box.top};
    ClientToScreen(container,&at);
    RECT prev;
    GetWindowRect(h,&prev);
    if(!window->isVisible()) {
        window->show();
        h=reinterpret_cast<HWND>(window->winId());
        SetWindowLongPtr(h,GWLP_HWNDPARENT,reinterpret_cast<LONG_PTR>(container));
        if(GetWindow(h,GW_OWNER)!=container) {detach(true);return;}
    }
    if(prev.left!=at.x || prev.top!=at.y || prev.right-prev.left!=box.right ||
       prev.bottom-prev.top!=box.bottom || !IsWindowVisible(h))
        SetWindowPos(h,nullptr,at.x,at.y,box.right,box.bottom,SWP_NOACTIVATE|SWP_NOZORDER|SWP_SHOWWINDOW);
}
API int kadr_qt_place(void *owner,int x,int y,int width,int height) {
    HWND parent=static_cast<HWND>(owner);
    if(width<0) { detach(true); return 1; }
    if(!IsWindow(parent)) return 0;
    if(!container) {
        separateGeometry=window->saveGeometry();
        separateFlags=window->windowFlags();
        window->hide();
        window->setWindowFlags(Qt::Tool|Qt::FramelessWindowHint|Qt::NoDropShadowWindowHint);
        window->setAttribute(Qt::WA_ShowWithoutActivating);
        HWND h=reinterpret_cast<HWND>(window->winId());
        SetWindowLongPtr(h,GWLP_HWNDPARENT,reinterpret_cast<LONG_PTR>(parent));
        container=parent;
        if(GetWindow(h,GW_OWNER)!=parent) { detach(true);return 0; }
        window->menuBar()->hide();
        window->statusBar()->hide();
        for(auto dock:docks) if(dock) { dock->setFloating(false);dock->show(); }
    }
    box={x,y,width,height};
    syncDock();
    return 1;
}
static QString tr(const char *a, const char *b) { return QString::fromUtf8(ru?a:b); }
static void dispatch(Event event) {
    const auto copy = listeners;
    for (auto item: copy) if (listeners.contains(item)) item.first(event,item.second);
}
API void obs_frontend_add_event_callback(Listener fn,void *data) {
    if(fn) listeners.append(qMakePair(fn,data));
}
API void obs_frontend_remove_event_callback(Listener fn,void *data) {
    listeners.removeAll(qMakePair(fn,data));
}
API void *obs_frontend_get_main_window() { return window; }
API void *obs_frontend_get_main_window_handle() { return reinterpret_cast<void *>(window->winId()); }
API bool obs_frontend_recording_active() { return state.load()!=0; }
API bool obs_frontend_recording_paused() { return state.load()==2; }
API bool obs_frontend_is_theme_dark() { return app->palette().color(QPalette::Window).lightness()<128; }
API void obs_frontend_recording_start() { if(auto f=notify.load()) f(1); }
API void obs_frontend_recording_stop() { if(auto f=notify.load()) f(2); }

static bool addDock(const char *id,QDockWidget *dock) {
    if(!id || !*id || !dock || docks.value(QString::fromUtf8(id)) || exiting) return false;
    const auto key=QString::fromUtf8(id);
    docks.insert(key,dock);
    dock->setObjectName(key);
    window->addDockWidget(Qt::LeftDockWidgetArea,dock);
    return true;
}
API bool obs_frontend_add_custom_qdock(const char *id,void *dock) {
    return addDock(id,static_cast<QDockWidget *>(dock));
}
API bool obs_frontend_add_dock_by_id(const char *id,const char *title,void *widget) {
    if(!widget || !id || !*id) return false;
    auto dock=new QDockWidget(QString::fromUtf8(title?title:id),window);
    if(!addDock(id,dock)) { delete dock; return false; }
    auto area=new QScrollArea(dock);
    area->setFrameShape(QFrame::NoFrame);
    area->setWidgetResizable(true);
    area->setWidget(static_cast<QWidget *>(widget));
    dock->setWidget(area);
    return true;
}
API void obs_frontend_remove_dock(const char *id) {
    if(!id) return;
    if(auto dock=docks.take(QString::fromUtf8(id))) {
        window->removeDockWidget(dock);
        delete dock.data();
    }
}

API void kadr_qt_init(const wchar_t *folder,const wchar_t *config,int probe,int russian,int recording) {
    probing=probe; ru=russian; state=recording;
    static int argc=1;
    static char name[]="KADR";
    static char *argv[]={name,nullptr};
    QCoreApplication::setLibraryPaths({QString::fromWCharArray(folder)});
    app=new QApplication(argc,argv);
    app->setApplicationName("KADR");
    app->setWindowIcon(QIcon(QDir(QString::fromWCharArray(folder)).filePath("Kadr.ico")));
    window=new QMainWindow;
    window->resize(600,680);
    window->setStyleSheet("QMainWindow::separator { width:5px; height:5px; } "
                          "QDockWidget::title { padding:5px; } QMenuBar::item { padding:4px 9px; }");
    window->setDockNestingEnabled(true);
    layout=new QSettings(QDir(QString::fromWCharArray(config)).filePath("panel.ini"),QSettings::IniFormat);
}

API const char *kadr_qt_discover() {
    dispatch(FinishedLoading);
    QJsonArray rows;
    for(auto it=docks.cbegin();it!=docks.cend();++it) if(it.value())
        rows.append(QJsonObject{{"id",it.key()},{"label",it.value()->windowTitle()}});
    static QByteArray data;
    data=QJsonDocument(rows).toJson(QJsonDocument::Compact);
    return data.constData();
}
static void displayState(bool control) {
    window->statusBar()->showMessage(state==2?tr("Пауза","Paused"):state==1?
        tr("● Идёт запись","● Recording"):control?tr("Управление записью разрешено","Recording controls enabled"):
        tr("Управление записью отключено","Recording controls disabled"));
}
API void kadr_qt_run(Poll poll,Notify send,int control,int embedded) {
    if(probing || docks.isEmpty()) return;
    if(control) notify=send;
    auto menu=window->menuBar()->addMenu(tr("Панели","Panels"));
    for(auto dock:docks) if(dock) menu->addAction(dock->toggleViewAction());
    auto pin=window->menuBar()->addAction(tr("Поверх окон","Always on top"));
    pin->setCheckable(true);
    QObject::connect(pin,&QAction::toggled,window,[](bool value){
        window->setWindowFlag(Qt::WindowStaysOnTopHint,value);
        window->show();
    });
    window->setWindowTitle(QString::fromUtf8("КАДР · ")+(docks.first()?docks.first()->windowTitle():docks.firstKey()));
    window->restoreGeometry(layout->value("geometry").toByteArray());
    window->restoreState(layout->value("docks").toByteArray());
    window->show();
    // The host is launched with SW_HIDE to suppress its console. Windows may
    // consume the first show request for the Qt top-level window as well.
    ShowWindow(reinterpret_cast<HWND>(window->winId()),embedded?SW_HIDE:SW_SHOW);
    for(auto dock:docks) if(dock) dock->show();
    displayState(control);
    QTimer timer;
    QObject::connect(&timer,&QTimer::timeout,window,[=]{
        int next=poll();
        syncDock();
        if(next==-1) { app->quit(); return; }
        if(next==3) {
            window->showNormal(); window->raise(); window->activateWindow();
            for(auto dock:docks) if(dock) dock->show();
        } else if(next>=0 && next<=2) {
            int old=state.exchange(next);
            if(old==next) return;
            if(!next) dispatch(RecordingStopped);
            else {
                if(!old) dispatch(RecordingStarted);
                if(next==2) dispatch(RecordingPaused);
                else if(old==2) dispatch(RecordingUnpaused);
            }
            displayState(control);
        }
    });
    timer.start(32);
    app->exec();
    notify=nullptr;
    detach(false);
    layout->setValue("geometry",window->saveGeometry());
    layout->setValue("docks",window->saveState());
}
API void kadr_qt_exit() {
    exiting=true;
    dispatch(Exit);
    for(auto dock:docks) delete dock.data();
    docks.clear();
    delete layout;
    delete window;
    window=nullptr;
    QCoreApplication::sendPostedEvents(nullptr,QEvent::DeferredDelete);
}
API void kadr_qt_finish() { delete app; app=nullptr; }
