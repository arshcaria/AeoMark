//! Windows 11 shows its window layouts when the pointer rests on a maximize
//! button. It only does so for a native one, and ours is drawn by the page. So
//! an invisible child window lies on top of it and says that it is the button.

use tauri::{AppHandle, Emitter, Manager, WebviewWindow, WindowEvent};
use windows_sys::{
    w,
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, WPARAM},
        System::LibraryLoader::GetModuleHandleW,
        UI::{
            Input::KeyboardAndMouse::{TrackMouseEvent, TME_LEAVE, TME_NONCLIENT, TRACKMOUSEEVENT},
            WindowsAndMessaging::*,
        },
    },
};

/// As in style.css: three buttons of this size in the top right corner.
const WIDTH: f64 = 44.0;
const HEIGHT: f64 = 40.0;
/// The top edge stays free for resizing the window.
const EDGE: f64 = 6.0;

struct Button {
    app: AppHandle,
    hover: bool,
    pressed: bool,
}

impl Button {
    fn set_hover(&mut self, hover: bool) {
        if self.hover != hover {
            self.hover = hover;
            let _ = self.app.emit("maximize-hover", hover);
        }
    }
}

pub fn attach(window: &WebviewWindow) {
    let Ok(parent) = window.hwnd() else { return };
    let class = w!("AeoMarkMaximizeButton");
    let button = Box::into_raw(Box::new(Button { app: window.app_handle().clone(), hover: false, pressed: false }));
    // SAFETY: runs on the thread of the parent window. The button is freed by
    // the window procedure when the child window is destroyed.
    let child = unsafe {
        let instance = GetModuleHandleW(std::ptr::null());
        let mut info: WNDCLASSW = std::mem::zeroed();
        info.lpfnWndProc = Some(procedure);
        info.hInstance = instance;
        info.lpszClassName = class;
        RegisterClassW(&info);
        CreateWindowExW(
            0,
            class,
            std::ptr::null(),
            WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
            0,
            0,
            0,
            0,
            parent.0 as HWND,
            std::ptr::null_mut(),
            instance,
            button.cast(),
        )
    };
    if child.is_null() {
        // Without it the button in the page still works, only without layouts.
        return;
    }
    let child = child as isize;
    place(window, child);
    let owner = window.clone();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. }) {
            place(&owner, child);
        }
    });
}

fn place(window: &WebviewWindow, child: isize) {
    let (Ok(size), Ok(scale)) = (window.inner_size(), window.scale_factor()) else { return };
    let edge = if window.is_maximized().unwrap_or(false) { 0.0 } else { EDGE };
    let px = |value: f64| (value * scale).round() as i32;
    // SAFETY: an invalid window handle only makes the call fail.
    unsafe {
        SetWindowPos(
            child as HWND,
            HWND_TOP,
            size.width as i32 - px(2.0 * WIDTH),
            px(edge),
            px(WIDTH),
            px(HEIGHT - edge),
            SWP_NOACTIVATE | SWP_NOOWNERZORDER,
        );
    }
}

unsafe extern "system" fn procedure(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if message == WM_NCCREATE {
        let create = &*(lparam as *const CREATESTRUCTW);
        SetWindowLongPtrW(window, GWLP_USERDATA, create.lpCreateParams as isize);
        return DefWindowProcW(window, message, wparam, lparam);
    }
    let pointer = GetWindowLongPtrW(window, GWLP_USERDATA) as *mut Button;
    if pointer.is_null() {
        return DefWindowProcW(window, message, wparam, lparam);
    }
    match message {
        WM_NCHITTEST => return HTMAXBUTTON as LRESULT,
        WM_NCMOUSEMOVE => {
            if !(*pointer).hover {
                let mut track = TRACKMOUSEEVENT {
                    cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                    dwFlags: TME_LEAVE | TME_NONCLIENT,
                    hwndTrack: window,
                    dwHoverTime: 0,
                };
                TrackMouseEvent(&mut track);
                (*pointer).set_hover(true);
            }
        }
        WM_NCMOUSELEAVE => {
            (*pointer).pressed = false;
            (*pointer).set_hover(false);
        }
        WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK => {
            (*pointer).pressed = true;
            return 0;
        }
        WM_NCLBUTTONUP => {
            if std::mem::take(&mut (*pointer).pressed) {
                let app = (*pointer).app.clone();
                toggle(&app);
            }
            return 0;
        }
        WM_NCDESTROY => {
            SetWindowLongPtrW(window, GWLP_USERDATA, 0);
            drop(Box::from_raw(pointer));
        }
        _ => {}
    }
    DefWindowProcW(window, message, wparam, lparam)
}

fn toggle(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else { return };
    let _ = if window.is_maximized().unwrap_or(false) { window.unmaximize() } else { window.maximize() };
}
