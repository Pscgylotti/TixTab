#include <windows.h>
#include <shobjidl.h>
#include <shlguid.h>

// Run on the Electron UI thread that owns the gesture and its OLE input queue.
class TabSource final : public IDropSource {
    LONG references = 1;
    RECT work;
    bool returned = false;
    bool inside() const {
        POINT p;
        return GetPhysicalCursorPos(&p) && PtInRect(&work, p);
    }
public:
    explicit TabSource(RECT area) : work(area) {}
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID id, void** result) override {
        if (!result) return E_POINTER;
        *result = nullptr;
        if (id != IID_IUnknown && id != IID_IDropSource) return E_NOINTERFACE;
        *result = static_cast<IDropSource*>(this);
        AddRef();
        return S_OK;
    }
    ULONG STDMETHODCALLTYPE AddRef() override { return InterlockedIncrement(&references); }
    ULONG STDMETHODCALLTYPE Release() override {
        ULONG count = InterlockedDecrement(&references);
        if (!count) delete this;
        return count;
    }
    HRESULT STDMETHODCALLTYPE QueryContinueDrag(BOOL escape, DWORD keys) override {
        if (escape || returned || inside()) return DRAGDROP_S_CANCEL;
        return keys & (MK_LBUTTON | MK_RBUTTON) ? S_OK : DRAGDROP_S_DROP;
    }
    HRESULT STDMETHODCALLTYPE GiveFeedback(DWORD) override {
        if (!returned && inside()) {
            returned = true;
            // Wake the nested drag loop on this thread even if the button stays down.
            PostThreadMessageW(GetCurrentThreadId(), WM_MOUSEMOVE, 0, 0);
        }
        return DRAGDROP_S_USEDEFAULTCURSORS;
    }
};

// Capture only the top band, then hide the actual HWND so other windows receive OLE drops.
class DragBand {
    HWND owner;
    HWND band = nullptr;
    HBITMAP image = nullptr;
    bool hidden = false;
    bool returnToEditor = true;
    static constexpr UINT flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE;
public:
    explicit DragBand(HWND window) : owner(window) {}
    bool show(int x, int y, int w, int h) {
        if (!IsWindowVisible(owner) || w <= 0 || h <= 0) return false;
        HDC screen = GetDC(nullptr);
        if (!screen) return false;
        HDC dc = CreateCompatibleDC(screen);
        image = CreateCompatibleBitmap(screen, w, h);
        HGDIOBJ previous = dc && image ? SelectObject(dc, image) : nullptr;
        bool captured = previous && previous != HGDI_ERROR &&
            BitBlt(dc, 0, 0, w, h, screen, x, y, SRCCOPY | CAPTUREBLT);
        if (previous) SelectObject(dc, previous);
        if (dc) DeleteDC(dc);
        ReleaseDC(nullptr, screen);
        if (!captured) return false;
        band = CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST,
            L"STATIC", L"", WS_POPUP | SS_BITMAP, x, y, w, h, nullptr, nullptr, GetModuleHandleW(nullptr), nullptr);
        if (!band) return false;
        SendMessageW(band, STM_SETIMAGE, IMAGE_BITMAP, reinterpret_cast<LPARAM>(image));
        hidden = SetWindowPos(owner, nullptr, 0, 0, 0, 0, flags | SWP_HIDEWINDOW) != FALSE;
        if (!hidden) return false;
        if (!SetWindowPos(band, HWND_TOPMOST, x, y, w, h, SWP_SHOWWINDOW | SWP_NOACTIVATE)) return false;
        UpdateWindow(band);
        return true;
    }
    void droppedOutside() { returnToEditor = false; }
    ~DragBand() {
        if (hidden && IsWindow(owner)) {
            if (returnToEditor) {
                SetWindowPos(owner, HWND_TOP, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
                SetForegroundWindow(owner);
            } else {
                SetWindowPos(owner, nullptr, 0, 0, 0, 0, flags | SWP_SHOWWINDOW);
            }
        }
        if (band) DestroyWindow(band);
        if (image) DeleteObject(image);
    }
};

namespace {
    // Main-process calls are serialized on the Electron UI thread.
    DragBand* activeBand = nullptr;
    RECT activeArea{};
    bool pointerOutside() {
        POINT point;
        return GetPhysicalCursorPos(&point) && !PtInRect(&activeArea, point);
    }
}

extern "C" __declspec(dllexport) int ProjectDragPending() {
    return activeBand && pointerOutside() && (GetAsyncKeyState(VK_LBUTTON) & 0x8000)
        && !(GetAsyncKeyState(VK_ESCAPE) & 0x8000);
}

extern "C" __declspec(dllexport) int BeginProjectDrag(UINT_PTR window, int x, int y, int w, int h) {
    if (activeBand || w <= 0 || h <= 0) return -1;
    activeArea = { x, y, x+w, y+h };
    activeBand = new DragBand(reinterpret_cast<HWND>(window));
    int result = 0;
    if (ProjectDragPending()) result = activeBand->show(x, y, w, h) ? 1 : -1;
    if (result != 1) {
        delete activeBand;
        activeBand = nullptr;
    }
    return result;
}

extern "C" __declspec(dllexport) void EndProjectDrag() {
    delete activeBand;
    activeBand = nullptr;
}

extern "C" __declspec(dllexport) int DropProjectFile(const wchar_t* file) {
    if (!ProjectDragPending()) return 1;
    if (FAILED(OleInitialize(nullptr))) return 2;
    IShellItem* item = nullptr;
    IDataObject* data = nullptr;
    HRESULT hr = SHCreateItemFromParsingName(file, nullptr, IID_PPV_ARGS(&item));
    if (SUCCEEDED(hr)) hr = item->BindToHandler(nullptr, BHID_DataObject, IID_PPV_ARGS(&data));
    DWORD effect = DROPEFFECT_NONE;
    if (SUCCEEDED(hr)) {
        auto source = new TabSource(activeArea);
        hr = DoDragDrop(data, source, DROPEFFECT_COPY, &effect);
        if (hr == DRAGDROP_S_DROP && effect == DROPEFFECT_COPY) activeBand->droppedOutside();
        source->Release();
    }
    if (data) data->Release();
    if (item) item->Release();
    OleUninitialize();
    return FAILED(hr) ? 2 : (hr == DRAGDROP_S_DROP && effect == DROPEFFECT_COPY ? 0 : 1);
}
