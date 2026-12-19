package
{
   import flash.display.DisplayObject;
   import flash.display.MovieClip;
   import net.wg.app.iml.base.StageResizeEvent;
   import net.wg.data.Aliases;
   import net.wg.data.constants.generated.LAYER_NAMES;
   import net.wg.gui.components.containers.MainViewContainer;
   import net.wg.gui.lobby.LobbyPage;
   import net.wg.gui.lobby.messengerBar.ButtonWithCounter;
   import net.wg.gui.lobby.messengerBar.MessengerBar;
   import net.wg.infrastructure.base.AbstractView;
   import net.wg.infrastructure.events.LifeCycleEvent;
   import net.wg.infrastructure.events.LoaderEvent;
   import net.wg.infrastructure.interfaces.IManagedContent;
   import net.wg.infrastructure.interfaces.IView;
   import net.wg.infrastructure.managers.impl.ContainerManagerBase;
   import scaleform.clik.constants.InvalidationType;
   import scaleform.clik.events.ButtonEvent;
   import scaleform.clik.utils.Constraints;

   public class StreamingDecalsButtonUI extends AbstractView
   {
      private static const BUTTON_NAME:String = "streamingDecalsBtn";

      public var onButtonClick:Function;

      private var _button:ButtonWithCounter = null;

      private var _messengerBar:MessengerBar = null;

      public function StreamingDecalsButtonUI()
      {
         super();
      }

      override protected function configUI() : void
      {
         var index:int = 0;
         var count:int = 0;
         var view:IView = null;
         var top:IManagedContent = null;
         super.configUI();
         var container:MainViewContainer = this.viewsContainer();
         if(container != null)
         {
            count = int(container.numChildren);
            while(index < count)
            {
               view = container.getChildAt(index) as IView;
               if(view != null)
               {
                  this.processView(view);
               }
               index++;
            }
            top = container.getTopmostView();
            if(top != null)
            {
               container.setFocusedView(top);
            }
         }
         App.instance.stage.addEventListener(StageResizeEvent.STAGE_RESIZE,this.onStageResize);
         (App.containerMgr as ContainerManagerBase).loader.addEventListener(LoaderEvent.VIEW_LOADED,this.onViewLoaded,false,0,true);
      }

      override protected function onDispose() : void
      {
         this.destroyButton();
         this.detachBar();
         (App.containerMgr as ContainerManagerBase).loader.removeEventListener(LoaderEvent.VIEW_LOADED,this.onViewLoaded);
         App.instance.stage.removeEventListener(StageResizeEvent.STAGE_RESIZE,this.onStageResize);
         super.onDispose();
      }

      override protected function draw() : void
      {
         super.draw();
         if(Boolean(isInvalid(InvalidationType.SIZE)) && this._messengerBar != null && this._button != null)
         {
            this.placeButton();
         }
      }

      override protected function nextFrameAfterPopulateHandler() : void
      {
         super.nextFrameAfterPopulateHandler();
         this.attachToApp();
      }

      private function viewsContainer() : MainViewContainer
      {
         var holder:Object = App.containerMgr.getContainer(LAYER_NAMES.LAYER_ORDER.indexOf(LAYER_NAMES.VIEWS));
         return holder as MainViewContainer;
      }

      private function attachToApp() : void
      {
         if(parent != App.instance)
         {
            (App.instance as MovieClip).addChild(this);
         }
      }

      private function onStageResize(param1:StageResizeEvent) : void
      {
         invalidateSize();
         validateNow();
      }

      private function onViewLoaded(param1:LoaderEvent) : void
      {
         this.processView(param1.view);
      }

      private function processView(param1:IView) : void
      {
         if(param1 == null || param1.as_config == null)
         {
            return;
         }
         if(param1.as_config.alias != Aliases.LOBBY)
         {
            return;
         }
         this.attachToApp();
         this.detachBar();
         this._messengerBar = (param1 as LobbyPage).messengerBar;
         this.createButton();
         this._messengerBar.addChild(DisplayObject(this._button));
         this._messengerBar.constraints.addElement(BUTTON_NAME,DisplayObject(this._button),Constraints.RIGHT);
         this._messengerBar.addEventListener(LifeCycleEvent.ON_AFTER_POPULATE,this.onBarPopulate);
         this._messengerBar.addEventListener(LifeCycleEvent.ON_BEFORE_DISPOSE,this.onBarDispose);
         this.placeButton();
         App.utils.scheduler.scheduleOnNextFrame(this.placeButton);
      }

      private function onBarPopulate(param1:LifeCycleEvent) : void
      {
         this.placeButton();
         App.utils.scheduler.scheduleOnNextFrame(this.placeButton);
      }

      private function onBarDispose(param1:LifeCycleEvent) : void
      {
         this.destroyButton();
         this.detachBar();
      }

      private function createButton() : void
      {
         this.destroyButton();
         this._button = App.utils.classFactory.getComponent("ButtonWithCounterUI",ButtonWithCounter) as ButtonWithCounter;
         this._button.name = BUTTON_NAME;
         this._button.label = "D";
         this._button.tooltip = "Декали";
         this._button.button.addEventListener(ButtonEvent.CLICK,this.onClick);
      }

      private function destroyButton() : void
      {
         if(this._button == null)
         {
            return;
         }
         if(this._button.button != null)
         {
            this._button.button.removeEventListener(ButtonEvent.CLICK,this.onClick);
         }
         if(this._messengerBar != null && this._messengerBar.constraints != null)
         {
            this._messengerBar.constraints.removeElement(BUTTON_NAME);
         }
         this.dropFromOrder();
         if(this._button.parent != null)
         {
            this._button.parent.removeChild(this._button);
         }
         if(!this._button.isDisposed())
         {
            this._button.dispose();
         }
         this._button = null;
      }

      private function detachBar() : void
      {
         if(this._messengerBar != null)
         {
            this._messengerBar.removeEventListener(LifeCycleEvent.ON_AFTER_POPULATE,this.onBarPopulate);
            this._messengerBar.removeEventListener(LifeCycleEvent.ON_BEFORE_DISPOSE,this.onBarDispose);
         }
         this._messengerBar = null;
      }

      private function onClick(param1:ButtonEvent) : void
      {
         if(this.onButtonClick != null)
         {
            this.onButtonClick();
         }
         App.toolTipMgr.hide();
      }

      private function placeButton() : void
      {
         var order:Object = null;
         if(this._messengerBar == null || this._button == null)
         {
            return;
         }
         this._button.y = this._messengerBar.notificationListBtn.y;
         order = this._messengerBar["_rightSideBtnsOrder"];
         if(order != null && order.indexOf(this._button) == -1)
         {
            order.splice(0,0,this._button);
         }
         if(this._messengerBar["_stageDimensions"] != null && this._messengerBar["_rightSideBtnsOrder"] != null && this._messengerBar["channelCarousel"] != null)
         {
            this._messengerBar["updateChannelCarouselWidth"]();
         }
      }

      private function dropFromOrder() : void
      {
         var order:Object = null;
         var index:int = -1;
         if(this._messengerBar == null || this._button == null)
         {
            return;
         }
         order = this._messengerBar["_rightSideBtnsOrder"];
         if(order == null)
         {
            return;
         }
         index = int(order.indexOf(this._button));
         if(index >= 0)
         {
            order.splice(index,1);
         }
      }
   }
}
